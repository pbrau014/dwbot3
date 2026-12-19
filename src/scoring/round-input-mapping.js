import { assessRoundCohort } from './round-cohort.js';
import { isMissingScoreEvidenceState, projectScoreInputToOne, raceTimeScoreInput } from './score-input-policy.js';
import { validateScoringGovernance, validateScoringNightKinds } from './governance.js';
import { isSupportedPrimaryMetric } from './metric-catalog.js';

export function mapRoundScoringInputs({ evidence, classWeights, tierPower = 1 } = {}) {
  const cohort = assessRoundCohort(evidence);
  if (!cohort.complete) return { ready: false, blockers: cohort.blockers, players: [] };
  const blockers = [];
  const classWeightsAreNeutral = classWeights && ['Destroyer', 'Cruiser', 'Battleship'].every(name => classWeights[name] === 1);
  const tierCoefficientIsNeutral = tierPower === 1;
  const games = evidence.games.filter(game => game.status !== 'void').sort((a, b) => a.game_number - b.game_number);
  if (Array.isArray(evidence.nightScoreKinds)) {
    const nightPolicy = validateScoringNightKinds(evidence.nightScoreKinds);
    if (!nightPolicy.valid) blockers.push({ code: nightPolicy.code, scoreKinds: nightPolicy.kinds || [] });
    else if (nightPolicy.scoreKind !== cohort.primaryMetric) blockers.push({ code: 'round_metric_differs_from_scoring_night_metric' });
    const phases = Array.isArray(evidence.nightPhases) ? evidence.nightPhases : [];
    if (phases.length !== 1) blockers.push({ code: 'scoring_night_phase_is_ambiguous' });
    const governance = validateScoringGovernance({
      fourNightFinal:evidence.fourNightFinal, priorPilotNightsScored:evidence.priorPilotNightsScored,
      eventShape: evidence.eventShape,
      phaseProfile: evidence.phaseProfile,
      tournamentPhase: phases.length === 1 ? phases[0] : null,
      scoreKind: cohort.scoreKind,
      requirePostseasonComplete: cohort.scoreKind === 'grand',
      postseasonCompleted: evidence.postseasonCompleted === true,
    });
    if (!governance.valid) blockers.push({ code: governance.code });
    if (Array.isArray(evidence.scoringNightKeysInRound) && evidence.scoringNightKeysInRound.length !== 1) {
      blockers.push({ code: 'scoring_round_spans_multiple_event_nights' });
    }
  }
  const players = evidence.participants.map(participant => ({
    id: participant.participant_id,
    games: games.map(game => {
      const assignment = evidence.assignments.find(item => item.participant_id === participant.participant_id && item.game_id === game.game_id);
      const ship = assignment.replayMetadata?.ship;
      const mappedShip = ship?.status === 'mapped';
      const weight = mappedShip ? classWeights?.[ship.shipClass] : null;
      const canUseNeutralMetadataDefaults = classWeightsAreNeutral && tierCoefficientIsNeutral;
      if ((!mappedShip || !Number.isFinite(weight) || weight <= 0) && !canUseNeutralMetadataDefaults) {
        blockers.push({ code: 'ship_scoring_metadata_unavailable', submissionId: assignment.submission_id });
        return null;
      }
      const effectiveWeight = mappedShip && Number.isFinite(weight) && weight > 0 ? weight : 1;
      const effectiveTier = mappedShip && Number.isFinite(ship.tier) && ship.tier > 0 ? ship.tier : 1;
      const fields = new Map(assignment.fields.map(field => [field.field_name, field]));
      const reportValue = name => {
        const field=fields.get(name==='base_xp'?'xp':name);
        if (field?.selected_correction_id || field?.review_state==='human_reviewed' ||
            field?.selected_candidate_id || field?.selected_replay_candidate_id ||
            field?.selected_python_log_candidate_id || assignment.organizerLogEvidence?.metric===name) return null;
        return assignment.readerReport?.values.find(item=>item.id===name)??null;
      };
      const sourceFor = fieldName => {
        if (assignment.organizerLogEvidence?.metric === fieldName) {
          return { fieldName, sourceKind: 'organizer_log_receipt', sourceId: assignment.organizerLogEvidence.receiptId };
        }
        const field = fields.get(fieldName === 'base_xp' ? 'xp' : fieldName);
        const manualClaims=(assignment.scoreMetricClaims||[]).filter(claim=>claim.metricCode===fieldName);
        if(manualClaims.length===1) return {fieldName,sourceKind:'manual_metric_claim',sourceId:manualClaims[0].claimId};
        if(manualClaims.length>1) return {fieldName,sourceKind:'ambiguous_manual_metric_claim'};
        if(reportValue(fieldName))return {fieldName,sourceKind:'participant_confirmed',sourceId:assignment.readerReport.reportId};
        if (!field) return { fieldName, sourceKind: 'unattributed' };
        for (const [column, sourceKind] of [
          ['selected_candidate_id', 'ocr_candidate'],
          ['selected_replay_candidate_id', 'replay_candidate'],
          ['selected_python_log_candidate_id', 'python_log_candidate'],
          ['selected_correction_id', 'human_correction'],
        ]) {
          if (typeof field[column] === 'string' && field[column]) return { fieldName, sourceKind, sourceId: field[column] };
        }
        return { fieldName, sourceKind: field.review_state === 'human_reviewed' ? 'human_reviewed_unlinked' : 'manual_or_unattributed' };
      };
      const scoreInputs = Array.isArray(assignment.scoreInputs) ? assignment.scoreInputs : [];
      const elapsedMetric = cohort.scoreKind === 'race' ? 'race_elapsed_seconds' : cohort.scoreKind === 'grand' ? 'grand_elapsed_seconds' : null;
      const elapsedMatches = elapsedMetric === null ? [] : scoreInputs.filter(input => input.metricCode === elapsedMetric);
      const elapsed = elapsedMatches.length === 1 && elapsedMatches[0].unit === 'seconds' && elapsedMatches[0].sourceKind === 'administrator_entry' && (elapsedMatches[0].value == null || (typeof elapsedMatches[0].value === 'number' && Number.isFinite(elapsedMatches[0].value) && elapsedMatches[0].value >= 0)) ? elapsedMatches[0] : null;
      const elapsedEvidence = elapsed ? {
        metricCode: elapsed.metricCode, unit: elapsed.unit, sourceKind: elapsed.sourceKind,
        sourceReference: elapsed.sourceReference, actorIdentity: elapsed.actorIdentity,
        recordedAt: elapsed.recordedAt, inputId: elapsed.inputId,
        history: Array.isArray(elapsed.history) ? elapsed.history : [],
      } : null;
      const scoreInputDefaults = [];
      const project = (fieldName, value, evidenceState) => {
        const projected = projectScoreInputToOne({ field: fieldName, value, evidenceState });
        if (!projected.valid) return null;
        if (projected.projected) scoreInputDefaults.push({
          field: fieldName,
          observedValue: projected.observedValue,
          effectiveValue: projected.effectiveValue,
          reason: projected.reason,
          evidenceStatePreserved: projected.evidenceState,
          policyId: projected.policyId,
        });
        return projected.effectiveValue;
      };
      const readScoreMetric = name => {
        if(isSupportedPrimaryMetric(name) && assignment.organizerLogEvidence?.metric !== name) {
          const matching=(assignment.scoreMetricClaims||[]).filter(claim=>claim.metricCode===name);
          if(matching.length>1) return null;
          if(matching.length===1) {
            if(matching[0].reviewState!=='accepted_for_score') return null;
            return project(name,matching[0].value,'human_reviewed');
          }
        }
        const fieldName=name==='base_xp'?'xp':name;
        const field = fields.get(fieldName);
        const reported=reportValue(name);
        if (reported) return project(name,reported.value,reported.value===0?'observed_zero':'populated');
        if (field?.selected_candidate_id || field?.selected_replay_candidate_id) {
          blockers.push({ code: 'held_automatic_score_source', fieldName, submissionId: assignment.submission_id });
          return null;
        }
        if (!field) return project(name, null, 'missing');
        if (isMissingScoreEvidenceState(field.review_state)) {
          if (field.selected_value_json == null) return project(name, null, field.review_state);
          let recordedValue;
          try { recordedValue = JSON.parse(field.selected_value_json); } catch { return null; }
          if (recordedValue == null) return project(name, null, field.review_state);
          if (recordedValue === 0) return project(name, 0, field.review_state);
          return null;
        }
        if (!['populated', 'human_reviewed'].includes(field.review_state)) return null;
        let value;
        try { value = JSON.parse(field.selected_value_json); } catch { return null; }
        return project(name, value, value === 0 ? 'observed_zero' : value == null ? 'missing' : field.review_state);
      };
      const readElapsed = () => {
        if (elapsedMatches.length > 1) return null;
        if (elapsedMatches.length === 0) {
          if (cohort.scoreKind === 'race') return raceTimeScoreInput(null, 'missing');
          return project(elapsedMetric, null, 'missing');
        }
        const input = elapsedMatches[0];
        if (input.sourceKind === 'verified_replay_metric') {
          blockers.push({ code: 'held_automatic_elapsed_source', metricCode: elapsedMetric, submissionId: assignment.submission_id });
          return null;
        }
        if (input.unit !== 'seconds' || input.sourceKind !== 'administrator_entry') return null;
        if (input.value != null && (typeof input.value !== 'number' || !Number.isFinite(input.value) || input.value < 0)) return null;
        if (cohort.scoreKind === 'race') return raceTimeScoreInput(input.value, input.value === 0 ? 'observed_zero' : input.value == null ? 'missing' : 'observed');
        return project(elapsedMetric, input.value, input.value === 0 ? 'observed_zero' : input.value == null ? 'missing' : 'observed');
      };
      // Timing evidence belongs exclusively to the two timing formula families.
      const effectiveElapsed = elapsedMetric === null ? null : readElapsed();
      if (elapsedMetric !== null && (effectiveElapsed === null || effectiveElapsed.valid === false)) blockers.push({ code: 'required_elapsed_seconds_invalid_or_ambiguous', submissionId: assignment.submission_id });
      const result = {
        tier: effectiveTier, classWeight: effectiveWeight, submissionId: assignment.submission_id,
        recordId: assignment.record_id, selectedAt: assignment.selected_at,
        ...(Array.isArray(assignment.physicalEvidence)?{physicalEvidence:assignment.physicalEvidence}:{}),
        ...(typeof assignment.scoringAuthoritySha256==='string'?{scoringAuthoritySha256:assignment.scoringAuthoritySha256}:{}),
        ...(typeof evidence.scoringPolicySha256==='string'?{scoringPolicySha256:evidence.scoringPolicySha256}:{}),
        ...(Array.isArray(evidence.openingSnapshots)?{gameId:game.game_id,openingSnapshotSha256:evidence.openingSnapshots.find(item=>item.gameId===game.game_id)?.snapshotSha256??null}:{}),
        shipProvenance: mappedShip ? ship.provenance : null,
        scoringMetadataDefaults: mappedShip ? [] : [{ field: 'ship_metadata', effectiveTier, effectiveClassWeight: effectiveWeight, reason: 'neutral_coefficients_make_ship_metadata_non_scoring' }],
      };
      if (cohort.scoreKind === 'race') {
        if (effectiveElapsed === null || !effectiveElapsed.valid) return null;
        if (effectiveElapsed.projected) scoreInputDefaults.push({
          field: elapsedMetric, observedValue: effectiveElapsed.observedValue,
          effectiveValue: null, reason: effectiveElapsed.reason,
          equivalentTo: effectiveElapsed.equivalentTo, scoreContribution: 0,
          evidenceStatePreserved: effectiveElapsed.evidenceState,
          policyId: effectiveElapsed.policyId,
        });
        return { ...result, metric: effectiveElapsed.raceNoPoints ? null : effectiveElapsed.effectiveValue, raceNoPoints: effectiveElapsed.raceNoPoints, scoreInputEvidence: elapsedEvidence, scoreInputDefaults };
      }
      if (cohort.scoreKind === 'grand') {
        if (effectiveElapsed === null) return null;
        const slots=game.formulaInputs??{damage:'damage',kills:'kills'};
        if(!isSupportedPrimaryMetric(slots.damage)||!isSupportedPrimaryMetric(slots.kills)) {
          blockers.push({code:'invalid_grand_workbook_inputs',gameId:game.game_id});
          return null;
        }
        const damage = readScoreMetric(slots.damage);
        const kills = readScoreMetric(slots.kills);
        if (damage === null || kills === null) {
          blockers.push({ code: 'required_scoring_metric_unavailable', submissionId: assignment.submission_id });
          return null;
        }
        return { ...result, damage, kills, time: effectiveElapsed, scoreInputEvidence: elapsedEvidence,
          scoreFieldEvidence: { damage: sourceFor(slots.damage), kills: sourceFor(slots.kills) }, scoreInputDefaults };
      }
      const metricName = cohort.primaryMetric;
      const metric = readScoreMetric(metricName);
      if (metric === null) blockers.push({ code: 'required_scoring_metric_unavailable', submissionId: assignment.submission_id });
      return { ...result, metric, scoreFieldEvidence: { [metricName]: sourceFor(metricName) }, scoreInputDefaults };
    }),
  }));
  if (cohort.scoreKind === 'race' && blockers.length === 0) {
    const raceEntries = players.flatMap(player => player.games);
    if (raceEntries.length > 0 && raceEntries.every(game => game?.raceNoPoints === true)) {
      blockers.push({ code: 'race_no_valid_elapsed_times' });
    }
  }
  return {
    ready: blockers.length === 0, scoreKind: cohort.scoreKind, metricCode: cohort.primaryMetric,
    configurationId: cohort.configurationId, blockers,
    players: blockers.length ? [] : players,
  };
}
