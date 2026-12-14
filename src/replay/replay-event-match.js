/** Match replay metadata to exactly one current scheduled event game. */
export function evaluateReplayEventGameMatch({ scheduledGames, eventConfigurationId, battleStartUtc, mapName, battleMode, selectedGameId = null } = {}) {
  const timestamp = value => typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : null;
  const battle = timestamp(battleStartUtc);
  if (!Array.isArray(scheduledGames) || typeof eventConfigurationId !== 'string' || !eventConfigurationId.trim() ||
      battle === null || typeof mapName !== 'string' || !mapName.trim() ||
      typeof battleMode !== 'string' || !battleMode.trim()) {
    return Object.freeze({ matches: false, matchingGameCount: 0, matchedGameId: null, reasons: Object.freeze(['scheduled_game_inputs_unavailable']) });
  }
  if (selectedGameId !== null && (typeof selectedGameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(selectedGameId))) {
    return Object.freeze({ matches: false, matchingGameCount: 0, matchedGameId: null, reasons: Object.freeze(['selected_game_invalid']) });
  }
  const matches = scheduledGames.filter(game => {
    const starts = timestamp(game?.starts_at);
    const ends = timestamp(game?.ends_at);
    return game?.event_configuration_id === eventConfigurationId &&
      ['open', 'closed'].includes(game?.status) &&
      starts !== null && ends !== null && ends >= starts &&
      battle >= starts && battle <= ends &&
      game?.map_name === mapName &&
      game?.battle_mode === battleMode;
  });
  // Selection constrains the independently verified schedule; it cannot
  // manufacture a match or resolve overlapping evidence by itself.
  if (matches.length === 1 && selectedGameId !== null && matches[0]?.game_id !== selectedGameId) {
    return Object.freeze({ matches: false, matchingGameCount: 1, matchedGameId: null, reasons: Object.freeze(['selected_game_not_matched']) });
  }
  const reasons = matches.length === 1 ? [] : [matches.length === 0 ? 'scheduled_game_not_matched' : 'scheduled_game_ambiguous'];
  return Object.freeze({
    matches: matches.length === 1,
    matchingGameCount: matches.length,
    matchedGameId: matches.length === 1 && typeof matches[0]?.game_id === 'string' ? matches[0].game_id : null,
    reasons: Object.freeze(reasons),
  });
}
/** Match an authoritative UTC replay timestamp to a configured active event window. */
export function evaluateReplayEventWindow({ event, battleStartUtc, membershipActive } = {}) {
  const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : null;
  const battle = timestamp(battleStartUtc);
  const start = timestamp(event?.startsAt);
  const end = timestamp(event?.endsAt);
  const reasons = [];
  if (event?.status !== 'active' || membershipActive !== true) reasons.push('inactive_event_or_membership');
  if (battle === null) reasons.push('battle_utc_time_unavailable');
  if (start === null || end === null || end < start) reasons.push('event_window_not_configured');
  if (battle !== null && start !== null && end !== null && (battle < start || battle > end)) reasons.push('battle_outside_event_window');
  return Object.freeze({ matches: reasons.length === 0, reasons: Object.freeze(reasons) });
}
