import { scoreMeasurementLabel, isSupportedPrimaryMetric, resolveMetricCollectionPolicyForNight } from '../scoring/metric-catalog.js';

// Use the configuration associated with this game, including after a postponement.
// Historical games without a selection keep their original formula and inputs.
export function gameMeasurements(game,configuration) {
  const kind=game.score_kind;
  const policy=configuration?.rulePackage?.metricCollectionPolicy;
  const night=game.scoring_night_key;
  const occurrence=policy?.scope==='per_occurrence_override' && policy.occurrences?.find(item=>item.occurrenceId===night);
  const slots=occurrence?.formulaInputs ? resolveMetricCollectionPolicyForNight(policy,night).formulaInputs : null;
  const primary=game.primary_metric||kind;
  const inputs=kind==='grand'?(slots||{damage:'damage',kills:'kills'}):kind==='race'?{}:{[kind]:primary};
  if(slots && (Object.keys(inputs).length!==Object.keys(slots).length ||
    Object.entries(inputs).some(([key,value])=>slots[key]!==value))) throw new Error('Workbook input does not match this game.');
  const metrics=[...new Set(Object.values(inputs))];
  if(metrics.some(id=>!isSupportedPrimaryMetric(id)) || (kind==='grand' && (!inputs.damage||!inputs.kills)))
    throw new Error('The game has no eligible scoring input.');
  const required=new Set(metrics);
  for(const [id,status] of Object.entries(occurrence?.effective||policy?.defaults||{})) {
    if(status==='required' && isSupportedPrimaryMetric(id) && kind!=='race') required.add(id);
  }
  const labels=Object.values(inputs).map(scoreMeasurementLabel);
  if(kind==='race'||kind==='grand') labels.push('Time (seconds)');
  return {inputs,metrics,required:[...required],label:labels.join(' + '),custom:Boolean(slots||primary!==kind)};
}

export function readGameMeasurements(db,gameId) {
  const row=db.prepare(`SELECT g.primary_metric,g.score_kind,g.scoring_night_key,c.configuration_json
    FROM event_games g JOIN event_configuration_versions c ON c.event_configuration_id=g.event_configuration_id
    AND c.event_id=g.event_id WHERE g.game_id=?`).get(gameId);
  return row?gameMeasurements(row,JSON.parse(row.configuration_json)):null;
}

export function assignedScoreInputs(db,submissionId,eventId) {
  const assignment=db.prepare(`SELECT g.game_id FROM submission_game_assignments a JOIN event_games g ON g.game_id=a.game_id
    WHERE a.submission_id=? AND g.event_id=? AND g.status IN ('open','closed')`).get(submissionId,eventId);
  return assignment?readGameMeasurements(db,assignment.game_id)?.metrics||[]:[];
}

