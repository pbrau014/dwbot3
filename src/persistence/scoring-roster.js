// Sample slots are organizer-generated placeholders, identified by both roster
// metadata and their event-scoped local identity.
export function fourNightScoringRosterPredicate(roster, participant, roundNumber) {
  if (roundNumber !== undefined && (!Number.isSafeInteger(roundNumber) || roundNumber < 1)) throw new Error('Invalid scoring round.');
  const eligibility = roundNumber === undefined ? '' : `${roster}.first_eligible_round <= ${roundNumber} AND
    (${roster}.withdrawn_from_round IS NULL OR ${roster}.withdrawn_from_round > ${roundNumber}) AND `;
  return `${eligibility}NOT EXISTS (SELECT 1 FROM current_tournament_decisions dq WHERE dq.event_id=${roster}.event_id
    AND dq.kind='disqualify' AND dq.subject=${roster}.participant_id) AND NOT (
    COALESCE(${roster}.roster_assignment, '')='Sample slot'
    AND ${participant}.discord_user_id LIKE ('pilot:' || ${roster}.event_id || ':%')
    AND EXISTS (
      SELECT 1 FROM pilot_setup ps WHERE ps.event_id=${roster}.event_id
        AND json_extract(ps.accepted_json, '$.format')='four_night_beta'
    )
  )`;
}
