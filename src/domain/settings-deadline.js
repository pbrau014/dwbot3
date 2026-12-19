const HOUR_MS = 60 * 60 * 1000;

// The instant is UTC. Resolve local schedule input in the event's zone before calling.
export function settingsDeadline(startsAt, now = new Date().toISOString()) {
  const start = Date.parse(startsAt);
  const reference = Date.parse(now);
  if (!Number.isFinite(start) || !Number.isFinite(reference) ||
      new Date(start).toISOString() !== startsAt || new Date(reference).toISOString() !== now) {
    throw new Error('A valid UTC match time and server time are required.');
  }
  const deadline = start - HOUR_MS;
  return Object.freeze({ locksAt: new Date(deadline).toISOString(), locked: reference >= deadline });
}

export function localNightKey(value,timeZone) {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value));
  const fields=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
  return [fields.year,fields.month,fields.day].join('-');
}

// Use the earliest saved match, including a voided occurrence that was replaced.
export function scheduleDeadlines(games, now = new Date().toISOString(), timezone='UTC') {
  const first = new Map();
  const keyFor=game=>game.scoring_night_key||localNightKey(game.starts_at,timezone);
  let earliest = null;
  for (const game of games) {
    const key = keyFor(game);
    if (!first.has(key) || game.starts_at < first.get(key)) first.set(key,game.starts_at);
    if (!earliest || game.starts_at < earliest) earliest=game.starts_at;
  }
  const nights = new Map();
  for(const [key,start] of first) nights.set(key,settingsDeadline(start,now));
  return { tournament:earliest?settingsDeadline(earliest,now):null, nights, forGame:game=>nights.get(keyFor(game)) };
}

export function describeSettingsDeadline(startsAt, timezone, now, scheduled = false) {
  if (!startsAt) return 'Choose a start time to see the settings deadline.';
  try {
    const {locksAt,locked} = settingsDeadline(startsAt,now);
    const label = new Intl.DateTimeFormat('en-US', {
      timeZone:timezone, dateStyle:'medium', timeStyle:'long',
    }).format(new Date(locksAt));
    return (locked && scheduled ? 'Settings locked ' : 'Settings lock ') + label +
      (locked && !scheduled ? '. This schedule locks settings immediately on acceptance.' : '.');
  } catch {
    return 'Check the start time and tournament time zone before saving.';
  }
}
