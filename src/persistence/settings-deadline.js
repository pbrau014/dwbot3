import { scheduleDeadlines } from '../domain/settings-deadline.js';

// Read the saved schedule inside the writer's transaction. Moving the proposed
// time must never move a deadline that has already passed. Keep voids in the
// calculation so replacing a game cannot reopen its original settings.
export function assertSettingsEditable(db,{eventId,nightKey=null,gameId,at}) {
  if (!db.isTransaction) throw new Error('Settings changes require a transaction.');
  const event = db.prepare('SELECT status,timezone FROM events WHERE event_id=?').get(eventId);
  if (!event) throw new Error('Tournament unavailable.');
  // A draft has no published schedule yet. Its first acceptance can start immediately.
  if (event.status === 'draft') return;
  const games = db.prepare('SELECT game_id,scoring_night_key,starts_at FROM event_games WHERE event_id=?').all(eventId);
  const deadlines=scheduleDeadlines(games,at,event.timezone);
  const deadline=gameId?deadlines.forGame(games.find(game=>game.game_id===gameId)):
    nightKey===null?deadlines.tournament:deadlines.nights.get(nightKey);
  if (!['scheduled','active','paused'].includes(event.status) || deadline?.locked) {
    throw Object.assign(new Error('Settings locked. Results and corrections remain available during play.'),
      {code:'settings_locked',locksAt:deadline?.locksAt??null});
  }
  return deadline;
}
