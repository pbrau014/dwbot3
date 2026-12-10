/** Load and validate a saved tournament before changing the active Admin view. */
export async function includeSelectedSavedTournament(events, eventId, loadEvent) {
  if (!Array.isArray(events) || typeof eventId !== 'string' || !eventId.trim() || typeof loadEvent !== 'function') {
    throw new TypeError('A saved tournament, event list, and event loader are required.');
  }
  if (events.some((event) => event?.eventId === eventId)) return events;
  const event = await loadEvent(eventId);
  if (event?.eventId !== eventId) throw new Error('saved_tournament_unavailable');
  return [...events, event];
}

export async function openSavedTournament({ eventId, loadEvents, commit } = {}) {
  if (typeof eventId !== 'string' || !eventId.trim() || typeof loadEvents !== 'function' || typeof commit !== 'function') {
    throw new TypeError('A saved tournament, event loader, and navigation callback are required.');
  }

  const events = await loadEvents(eventId);
  if (!Array.isArray(events) || !events.some((event) => event?.eventId === eventId)) {
    throw new Error('saved_tournament_unavailable');
  }

  await commit();
}

export function savedTournamentOpenMessage(error) {
  if (error?.message === 'saved_tournament_unavailable') {
    return 'This tournament is no longer available to your local account. Reload the saved tournament list and choose another.';
  }
  if (error?.message === 'session_required' || error?.message === 'launcher_required') {
    return 'Your protected session has expired. Reopen DWBOT from its shortcut. Your saved tournament was not changed.';
  }
  if (error?.message === 'request_timed_out') {
    return 'DWBOT did not respond while loading this tournament. Your saved setup was not changed. Check the local connection and try again.';
  }
  return 'DWBOT could not load this tournament. Your saved setup was not changed. Check the local connection and try again.';
}
