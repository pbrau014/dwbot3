import { publishedFixturePolicy } from './published-fixtures.js';
import { FIXED_METRIC_TIEBREAKS } from './fixture-standings.js';

export function parsePublishedTournamentPolicy(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let parsed;
  try { parsed = JSON.parse(value); }
  catch { return null; }
  try { return Object.freeze(publishedFixturePolicy(parsed)); }
  catch { return null; }
}

export function compileTournamentPolicy(answers) {
  const advancement = answers?.advancement_policy;
  const seeding = answers?.seeding_and_ties;
  const advancementText = typeof advancement === 'string' ? advancement : advancement?.detail;
  const seedingText = typeof seeding === 'string' ? seeding : seeding?.detail;
  const raw = advancementText || seedingText;
  const policy = parsePublishedTournamentPolicy(raw);
  if (!policy) return Object.freeze({ status: 'needs_structured_published_policy', policy: null });
  return Object.freeze({ status: 'host_review_required', policy: { ...policy, tiebreaks: FIXED_METRIC_TIEBREAKS } });
}
