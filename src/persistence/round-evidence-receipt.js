import { createHash } from 'node:crypto';

// Bind the selected score inputs, not only the record identity. Ordered rows
// originate in the persistence read; no raw evidence is added to the receipt.
export function computeRoundAssignmentSha256(row) {
  if (!Array.isArray(row?.fields) || !Array.isArray(row?.scoreMetricClaims) ||
      !Array.isArray(row?.scoreInputs) || !row.evidenceStatuses ||
      typeof row.evidenceStatuses !== 'object' || Array.isArray(row.evidenceStatuses)) return null;
  try {
    return createHash('sha256').update(JSON.stringify([
      row.fields,row.scoreMetricClaims,row.scoreInputs,row.replayMetadata?.ship??null,
      row.required_fields_json??null,row.evidenceStatuses,
      ...(row.organizerLogEvidence ? [row.organizerLogEvidence] : []),
      ...(row.readerReport ? [row.readerReport] : []),
    ]),'utf8').digest('hex');
  } catch { return null; }
}

// Bind current rule/configuration and saved coefficient revisions to each round.
// A change in an effective authority requires a fresh calculation, even if the
// selected records and numeric scores have not changed.
export function readRoundPolicySha256(db,{eventId,configurationId,scoringNightKey,nightPhases}={}) {
  if(typeof configurationId!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(scoringNightKey||'')||!Array.isArray(nightPhases)||nightPhases.length!==1)return null;
  const config=db.prepare('SELECT event_configuration_id,configuration_json,configuration_sha256 FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get(eventId);
  const rule=db.prepare('SELECT r.rule_set_id,r.source_sha256,r.status FROM events e JOIN scoring_rule_sets r ON r.rule_set_id=e.scoring_rule_set_id WHERE e.event_id=?').get(eventId);
  if(!config||config.event_configuration_id!==configurationId||rule?.status!=='active'||createHash('sha256').update(config.configuration_json,'utf8').digest('hex')!==config.configuration_sha256)return null;
  const policy=JSON.parse(config.configuration_json);
  const profile=db.prepare('SELECT scoring_profile_id,score_kind,profile_version,settings_json,class_weights_json,profile_sha256 FROM event_scoring_coefficient_versions WHERE event_id=? AND event_configuration_id=? AND scoring_night_key=? ORDER BY profile_version DESC LIMIT 1').get(eventId,configurationId,scoringNightKey)??null;
  const phase=nightPhases[0];
  const phasePool=policy?.rulePackage?.prizeConfiguration?.equationPoolSchedule?.choiceId==='amount_by_phase'
    ?db.prepare('SELECT phase_pool_id,profile_version,pool_amount,profile_sha256 FROM event_scoring_phase_pool_versions WHERE event_id=? AND event_configuration_id=? AND tournament_phase=? ORDER BY profile_version DESC LIMIT 1').get(eventId,configurationId,phase)??null:null;
  return createHash('sha256').update(JSON.stringify([eventId,configurationId,config.configuration_sha256,rule,scoringNightKey,phase,profile,phasePool]),'utf8').digest('hex');
}

// Revalidate the saved scoring receipt against current verified assignments.
export function matchesCurrentRoundEvidence(current, inputEvidence) {
  if (!Array.isArray(current?.assignments) || !Array.isArray(current?.games) ||
      !Array.isArray(current?.participants) || !Array.isArray(current?.openingAuthorityBlockers) ||
      current.openingAuthorityBlockers.length || !Array.isArray(inputEvidence?.players)) return false;
  if(typeof current.scoringPolicySha256!=='string'||! /^[a-f0-9]{64}$/.test(current.scoringPolicySha256)||current.scoringPolicySha256!==inputEvidence.scoringPolicySha256)return false;
  const games = current.games.filter(game => game.status !== 'void');
  const participants = current.participants.map(row => row.participant_id);
  if (!games.length || games.some(game => game.status !== 'closed') || !participants.length ||
      new Set(participants).size !== participants.length || new Set(games.map(game=>game.game_id)).size !== games.length ||
      inputEvidence.players.length !== participants.length ||
      new Set(inputEvidence.players.map(player=>player?.id)).size !== participants.length) return false;
  const assignments = new Map();
  const gameIds = new Set(games.map(game=>game.game_id));
  const participantIds = new Set(participants);
  const voidGameIds = new Set(current.games.filter(game=>game.status==='void').map(game=>game.game_id));
  for (const row of current.assignments) {
    if (!row || !Array.isArray(row.evidenceBlockers) || row.evidenceBlockers.length) return false;
    if (voidGameIds.has(row.game_id)) continue;
    if (!gameIds.has(row.game_id) || !participantIds.has(row.participant_id)) return false;
    const key = JSON.stringify([row.participant_id,row.game_id]);
    if (assignments.has(key)) return false;
    assignments.set(key,row);
  }
  if (assignments.size !== games.length * participants.length) return false;
  for (const player of inputEvidence.players) {
    if (!participantIds.has(player?.id) || !Array.isArray(player.games) ||
        player.games.length !== games.length || new Set(player.games.map(game=>game?.gameId)).size !== games.length) return false;
    for (const game of player.games) {
      const row = assignments.get(JSON.stringify([player.id,game?.gameId]));
      if (!row || !Array.isArray(row.evidenceBlockers) || row.evidenceBlockers.length ||
          !Array.isArray(row.physicalEvidence) || !Array.isArray(game.physicalEvidence) ||
          typeof row.submission_id !== 'string' || typeof row.record_id !== 'string' || typeof row.selected_at !== 'string' ||
          row.submission_id !== game.submissionId || row.record_id !== game.recordId || row.selected_at !== game.selectedAt ||
          JSON.stringify(row.physicalEvidence) !== JSON.stringify(game.physicalEvidence) ||
          typeof game.scoringAuthoritySha256 !== 'string' ||
          computeRoundAssignmentSha256(row) !== game.scoringAuthoritySha256) return false;
    }
  }
  return true;
}

export function commonRoundEvidence(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  try {
    const receipt = JSON.parse(rows[0].structured_result_json).inputEvidence;
    if (!receipt || typeof receipt !== 'object') return null;
    const encoded = JSON.stringify(receipt);
    return rows.every(row=>JSON.stringify(JSON.parse(row.structured_result_json).inputEvidence)===encoded)?receipt:null;
  } catch { return null; }
}
