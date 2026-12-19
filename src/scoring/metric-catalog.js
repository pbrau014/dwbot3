/**
 * Host-facing metric inventory. A listed candidate is not automatically a
 * supported score input: scoreEligible is true only for mappings validated by
 * the parser and scoring governance.
 */
export const METRIC_CATALOG_VERSION = 'dwbot-metric-catalog-2026-11-12.v4';

// Only scalar, higher-is-better values can enter the standard share equation.
// Directionally inverse, composite, contextual, and reward values remain
// collectable but cannot become primary metrics without a separate mapping.
const SCORE_ELIGIBLE_MANUAL = new Set([
  'base_xp', 'warships_damaged', 'spotting_damage', 'potential_damage',
  'warships_spotted', 'squadrons_spotted', 'objective_points',
  'key_area_defense', 'fires', 'incapacitated', 'aircraft_damage',
  'artillery_hits', 'artillery_damage', 'he_hits', 'he_damage',
  'ap_hits', 'ap_damage',
]);

const logMetrics = [
  ['damage', 'Damage caused to ships', 'data.damage', 'verified_sample_mapping', true, 'damage'],
  ['kills', 'Warships destroyed (kills)', 'data.shipsKilled', 'verified_sample_mapping', true, 'kills'],
  ['credits', 'Credits total (may include modifiers)', 'economicCurrency.credits', 'verified_visible_examples', false, null],
  ['ship_xp', 'Ship XP total; never Base XP', 'economicCurrency.exp', 'verified_visible_examples', false, null],
  ['free_xp', 'Free XP', 'economicCurrency.freeXP', 'verified_visible_examples', false, null],
];

const manualMetrics = [
  ['base_xp', 'Base XP (manual; distinct from Ship XP and Free XP)', 'Team Score screenshot', 'base_xp', 'integer'],
  ['damage_received', 'Damage received', 'Detailed Report screenshot', 'damage', 'integer'],
  ['warships_damaged', 'Warships damaged', 'Detailed Report screenshot', 'ships', 'integer'],
  ['spotting_damage', 'Spotting damage', 'Detailed Report screenshot', 'damage', 'integer'],
  ['potential_damage', 'Potential damage', 'Detailed Report screenshot', 'damage', 'integer'],
  ['warships_spotted', 'Warships spotted', 'Detailed Report screenshot', 'ships', 'integer'],
  ['squadrons_spotted', 'Squadrons spotted', 'Detailed Report screenshot', 'squadrons', 'integer'],
  ['capture_points', 'Capture points (preserve displayed components)', 'Detailed Report screenshot', 'points_pair', 'pair'],
  ['defense_points', 'Defense points (preserve displayed components)', 'Detailed Report screenshot', 'points_pair', 'pair'],
  ['objective_points', 'Objective points', 'Detailed Report screenshot', 'points', 'integer'],
  ['key_area_defense', 'Key Area defense', 'Detailed Report screenshot', 'points', 'integer'],
  ['points_deduction', 'Points deduction (signed value)', 'Detailed Report screenshot', 'points', 'signed_integer'],
  ['fires', 'Fires started', 'Detailed Report screenshot', 'fires', 'integer'],
  ['incapacitated', 'Ships incapacitated', 'Detailed Report screenshot', 'ships', 'integer'],
  ['aircraft_lost', 'Aircraft lost', 'Detailed Report screenshot', 'aircraft', 'integer'],
  ['aircraft_damage', 'Damage caused to aircraft', 'Detailed Report screenshot', 'damage', 'integer'],
  ['artillery_hits', 'Artillery hits', 'Detailed Report screenshot', 'hits', 'integer'],
  ['artillery_damage', 'Artillery damage', 'Detailed Report screenshot', 'damage', 'integer'],
  ['he_hits', 'High-explosive (HE) hits', 'Detailed Report screenshot', 'hits', 'integer'],
  ['he_damage', 'High-explosive (HE) damage', 'Detailed Report screenshot', 'damage', 'integer'],
  ['ap_hits', 'Armor-piercing (AP) hits', 'Detailed Report screenshot', 'hits', 'integer'],
  ['ap_damage', 'Armor-piercing (AP) damage', 'Detailed Report screenshot', 'damage', 'integer'],
  ['battle_duration', 'Battle duration', 'Detailed Report screenshot', 'seconds', 'integer'],
  ['time_spent_in_battle', 'Time spent in battle', 'Detailed Report screenshot', 'seconds', 'integer'],
  ['distance_traveled', 'Distance traveled', 'Detailed Report screenshot', 'kilometers', 'decimal'],
];

const informationalKeys = [
  ['arena_unique_id', 'arenaUniqueID', 'Battle join identifier; use only for replay/log matching, not as a performance metric'],
  ['battle_create_time', 'battleCreateTime', 'Battle creation time; context only until timestamp mapping is verified'],
  ['map_type_id', 'mapTypeId', 'Map identifier; display-name mapping unverified'],
  ['game_mode', 'gameMode', 'Mode identifier; display mapping unverified'],
  ['pve', 'pve', 'PvE flag; semantics/build coverage require validation'],
  ['team_build_type_id', 'teamBuildTypeId', 'Team-build context; semantics unverified'],
  ['team_id', 'teamId', 'Team identifier; outcome mapping unverified'],
  ['winner_team_id', 'winnerTeamId', 'Winning team identifier; outcome mapping unverified'],
  ['rank_info', 'rankInfo', 'Rank context; nested schema unverified'],
  ['team_ladder_place', 'teamLadderPlace', 'Team ladder placement; meaning/context unverified'],
  ['ship_id', 'shipId', 'Ship identifier; display mapping unverified'],
  ['bonus_currency', 'bonusCurrency', 'Alternate currency/adjustment; no score mapping'],
  ['credits_compensation', 'creditsCompensation', 'Credit compensation; do not merge into Credits without a rule'],
  ['credits_penalty', 'creditsPenalty', 'Credit penalty; do not merge into Credits without a rule'],
  ['exp_penalty', 'expPenalty', 'XP penalty; XP category mapping unverified'],
  ['crew_xp', 'economicCurrency.crewXP', 'Crew XP; no verified scoreboard mapping'],
  ['elite_xp', 'economicCurrency.eliteXP', 'Elite XP; no verified scoreboard mapping'],
  ['achievements', 'achievements', 'Achievement payload; empty in the eight samples'],
  ['statist_achievements', 'statist_achievements', 'Achievement/statistic payload; semantics unverified'],
  ['mastery_sign', 'mastery_sign', 'Mastery metadata; semantics unverified'],
  ['tasks_info', 'sseTasksInfo', 'Nested task payload; not exhaustively interpreted'],
  ['killer_weapon', 'killerWeapon', 'Kill attribution/context; not a kill count'],
  ['account_leveling', 'accLeveling', 'Account progression metadata; not a battle score mapping'],
  ['aogas_factor', 'aogasFactor', 'Modifier metadata; semantics unverified'],
  ['has_arc', 'hasArc', 'Account/status flag; not a performance score mapping'],
  ['is_afk', 'isAFK', 'Battle status flag; not a performance score mapping'],
  ['is_leaver', 'isLeaver', 'Battle status flag; not a performance score mapping'],
  ['is_team_killer', 'isTShooter', 'Conduct/status flag; not a performance score mapping'],
];

export const METRIC_CATALOG = Object.freeze([
  ...logMetrics.map(([id, label, sourcePath, mappingStatus, scoreEligible, scoreKind]) => Object.freeze({
    id, label, sourceType: 'python_log', sourcePath, mappingStatus, scoreEligible, scoreKind,
    valueEntry: id === 'damage' || id === 'kills' ? 'automatic_candidate' : 'automatic_candidate_supplemental',
    defaultPolicy: id === 'damage' ? 'required' : 'optional',
    evidence: id === 'damage' || id === 'kills' ? 'python_log_and_replay_crosswalk' : 'matching_screenshot_examples',
  })),
  ...manualMetrics.map(([id, label, evidence, unit, valueShape]) => Object.freeze({
    id, label, sourceType: 'participant_manual', sourcePath: null,
    mappingStatus: 'manual_only_no_log_mapping', scoreEligible: SCORE_ELIGIBLE_MANUAL.has(id),
    scoreKind: SCORE_ELIGIBLE_MANUAL.has(id) ? 'single_metric' : null,
    scoreDirection: SCORE_ELIGIBLE_MANUAL.has(id) ? 'higher_is_better' : null,
    valueEntry: 'manual_claim', defaultPolicy: 'optional', evidence, unit, valueShape,
  })),
  ...informationalKeys.map(([id, sourcePath, label]) => Object.freeze({
    id, label, sourceType: 'python_log', sourcePath, mappingStatus: 'observed_key_unmapped',
    scoreEligible: false, scoreKind: null, valueEntry: 'restricted_candidate_or_context',
    // Optional means the host can consider/report it; it never promotes a
    // context key to automatic persistence or score eligibility by itself.
    defaultPolicy: 'optional', evidence: 'eight_sample_key_inventory_only',
  })),
]);

const metricById = new Map(METRIC_CATALOG.map((item) => [item.id, item]));

/** Return the only log field eligible for extraction for this round. */
export function logScoreSourcePath(configuredMetric) {
  const metric = metricById.get(configuredMetric);
  return metric?.sourceType === 'python_log' && metric.scoreEligible === true ? metric.sourcePath : null;
}

/** Validate a decoded score-only submission against the server's round configuration. */
export function validateLogScoreMetrics(metrics, configuredMetric) {
  if (!logScoreSourcePath(configuredMetric)) {
    throw new Error('This round does not use a score metric from the battle log.');
  }
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics) ||
      Object.keys(metrics).length !== 1 || !Object.hasOwn(metrics, configuredMetric)) {
    throw new Error('Send only the score metric configured for this round.');
  }
  const value = metrics[configuredMetric];
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('The score metric must be a non-negative whole number.');
  }
  return Object.freeze({ [configuredMetric]: value });
}
export const SINGLE_METRIC_PRIMARY_IDS = Object.freeze(METRIC_CATALOG.filter((item) => item.scoreEligible).map((item) => item.id));

export function isSupportedPrimaryMetric(id) {
  return typeof id === 'string' && metricById.get(id)?.scoreEligible === true;
}

export function scoringFormulaKindForMetric(id) {
  if (!isSupportedPrimaryMetric(id)) return null;
  return id === 'kills' ? 'kills' : 'damage';
}

export function scoreMeasurementLabel(id) {
  if(!isSupportedPrimaryMetric(id))throw new Error('Unknown measured score input.');
  if(id==='kills')return 'Kills (ships)';
  if(id==='damage')return 'Damage (HP)';
  if(id==='base_xp')return 'Base XP';
  const metric=metricById.get(id);
  const unit=metric.unit.replaceAll('_',' ');
  return metric.label.toLowerCase()===unit.toLowerCase()?metric.label:metric.label+' ('+unit+')';
}

export function isGrandMeasurementLabel(value) {
  const labels=new Set(SINGLE_METRIC_PRIMARY_IDS.map(scoreMeasurementLabel));
  const parts=typeof value==='string'?value.split(' + '):[];
  return parts.length===3 && labels.has(parts[0]) && labels.has(parts[1]) && parts[2]==='Time (seconds)';
}

// Persisted v4 policy authority. Deliberately independent of the live catalog:
// a later change to collection IDs or eligibility must not reinterpret saved v4.
// Source: metric-catalog.js v4 blob 41cf336598282f94ad75e34c4c946bd042edc3a7.
const SAVED_V4_POLICY_CONTRACT = Object.freeze({
  version: 'dwbot-metric-catalog-2026-11-12.v4',
  ids: Object.freeze([
    "damage", "kills", "credits", "ship_xp", "free_xp",
    "base_xp", "damage_received", "warships_damaged", "spotting_damage", "potential_damage",
    "warships_spotted", "squadrons_spotted", "capture_points", "defense_points", "objective_points",
    "key_area_defense", "points_deduction", "fires", "incapacitated", "aircraft_lost",
    "aircraft_damage", "artillery_hits", "artillery_damage", "he_hits", "he_damage",
    "ap_hits", "ap_damage", "battle_duration", "time_spent_in_battle", "distance_traveled",
    "arena_unique_id", "battle_create_time", "map_type_id", "game_mode", "pve",
    "team_build_type_id", "team_id", "winner_team_id", "rank_info", "team_ladder_place",
    "ship_id", "bonus_currency", "credits_compensation", "credits_penalty", "exp_penalty",
    "crew_xp", "elite_xp", "achievements", "statist_achievements", "mastery_sign",
    "tasks_info", "killer_weapon", "account_leveling", "aogas_factor", "has_arc",
    "is_afk", "is_leaver", "is_team_killer",
  ]),
  eligible: Object.freeze([
    "damage", "kills", "base_xp", "warships_damaged", "spotting_damage",
    "potential_damage", "warships_spotted", "squadrons_spotted", "objective_points", "key_area_defense",
    "fires", "incapacitated", "aircraft_damage", "artillery_hits", "artillery_damage",
    "he_hits", "he_damage", "ap_hits", "ap_damage",
  ]),
});

function validateMetricCollectionPolicy({ scope = 'tournament_wide', defaults, defaultPrimaryMetric = 'damage', occurrences = [] } = {}, contract) {
  const allowedIds = new Set(contract.ids);
  const eligibleIds = new Set(contract.eligible);
  if (!['tournament_wide', 'per_occurrence_override'].includes(scope)) throw new Error('Invalid metric policy scope.');
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) throw new Error('A complete tournament metric policy is required.');
  const ids = Object.keys(defaults);
  if (ids.length !== contract.ids.length || contract.ids.some((id) => !Object.hasOwn(defaults, id)) || ids.some((id) => !allowedIds.has(id))) {
    throw new Error('Metric policy must define exactly the catalog metrics.');
  }
  for (const id of contract.ids) {
    if (!['required', 'optional', 'not_collected'].includes(defaults[id])) throw new Error('Invalid metric policy status: ' + id);
  }
  if (!eligibleIds.has(defaultPrimaryMetric) || defaults[defaultPrimaryMetric] !== 'required') throw new Error('The default standard scoring metric must be required.');
  if (!Array.isArray(occurrences)) throw new Error('Occurrence metric policies must be an array.');
  const occurrenceIds = new Set();
  const checkedOccurrences = occurrences.map((occurrence) => {
    if (!occurrence || typeof occurrence.occurrenceId !== 'string' || !occurrence.occurrenceId.trim() || occurrenceIds.has(occurrence.occurrenceId)) throw new Error('Occurrence policy requires unique occurrence IDs.');
    occurrenceIds.add(occurrence.occurrenceId);
    const changes = occurrence.overrides || {};
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('Occurrence metric overrides must be an object.');
    const effective = { ...defaults, ...changes };
    for (const [id, status] of Object.entries(effective)) {
      if (!allowedIds.has(id) || !['required', 'optional', 'not_collected'].includes(status)) throw new Error('Invalid occurrence metric override: ' + id);
    }
    const primaryMetric = occurrence.primaryMetric ?? defaultPrimaryMetric;
    if (!eligibleIds.has(primaryMetric) || effective[primaryMetric] !== 'required') throw new Error('The selected standard scoring metric must be required for its occurrence.');
    const slots = occurrence.formulaInputs;
    if (slots !== undefined) {
      if (scope !== 'per_occurrence_override' || !slots || typeof slots !== 'object' || Array.isArray(slots) ||
          !Object.keys(slots).length || Object.entries(slots).some(([slot,id]) =>
            !['damage','kills'].includes(slot) || !eligibleIds.has(id) || effective[id] !== 'required') ||
          (slots.damage ?? slots.kills) !== primaryMetric) throw new Error('Workbook inputs must be required, eligible measurements for this night.');
    }
    // Choosing another primary metric permits Damage to become optional.
    return Object.freeze({ occurrenceId: occurrence.occurrenceId, primaryMetric,
      ...(slots ? { formulaInputs: Object.freeze({...slots}) } : {}),
      overrides: Object.freeze({ ...changes }), effective: Object.freeze(effective) });
  });
  return Object.freeze({ schemaVersion: 1, catalogVersion: contract.version, scope, defaultPrimaryMetric,
    defaults: Object.freeze({ ...defaults }), occurrences: Object.freeze(checkedOccurrences),
    status: 'host_selected_draft_policy_not_enforced' });
}

/** Create a new policy against the current catalog, never as an implicit migration. */
export function createMetricCollectionPolicy(options = {}) {
  return validateMetricCollectionPolicy(options, {
    version: METRIC_CATALOG_VERSION,
    ids: METRIC_CATALOG.map(({ id }) => id),
    eligible: SINGLE_METRIC_PRIMARY_IDS,
  });
}

/** Validate saved policy against its own known contract, without changing stored bytes. */
export function readSavedMetricCollectionPolicy(policy) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy) ||
      policy.schemaVersion !== 1 || policy.catalogVersion !== SAVED_V4_POLICY_CONTRACT.version) {
    throw new Error('A validated metric collection policy is required.');
  }
  // A persisted policy has explicit configuration. Do not infer missing historical selections.
  if (!Object.hasOwn(policy, 'scope') || !Object.hasOwn(policy, 'defaultPrimaryMetric') ||
      !Object.hasOwn(policy, 'defaults') || !Object.hasOwn(policy, 'occurrences') ||
      policy.scope === undefined || policy.defaultPrimaryMetric === undefined || policy.occurrences === undefined) {
    throw new Error('A validated metric collection policy is required.');
  }
  return validateMetricCollectionPolicy(policy, SAVED_V4_POLICY_CONTRACT);
}

/** Resolve the host-selected supported standard metric for one scheduled local night. */
export function resolveMetricCollectionPolicyForNight(policy, nightKey) {
  const validated = readSavedMetricCollectionPolicy(policy);
  if (typeof nightKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(nightKey) ||
      !Number.isFinite(Date.parse(nightKey + 'T00:00:00.000Z')) || new Date(nightKey + 'T00:00:00.000Z').toISOString().slice(0, 10) !== nightKey) {
    throw new Error('A valid scoring night key is required to resolve metric policy.');
  }
  const override = validated.scope === 'per_occurrence_override'
    ? validated.occurrences.find((item) => item.occurrenceId === nightKey)
    : null;
  return Object.freeze({ occurrenceId: nightKey,
    primaryMetric: override?.primaryMetric ?? validated.defaultPrimaryMetric,
    ...(override?.formulaInputs ? {formulaInputs:override.formulaInputs} : {}),
    source: override ? 'occurrence_override' : 'tournament_default' });
}

export function getDefaultMetricPolicyAnswers() {
  return Object.freeze(Object.fromEntries(METRIC_CATALOG.map(({ id, defaultPolicy }) => [id, defaultPolicy])));
}
