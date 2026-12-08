const ROSTER_PAGES = Object.freeze(['team_roster', 'standings', 'battle_scores', 'round_scores']);
const STANDING_COLUMNS = Object.freeze([
  Object.freeze({ field: 'overall_standing', pages: Object.freeze(['standings']) }),
  Object.freeze({ field: 'player_display_name', pages: ROSTER_PAGES }),
  Object.freeze({ field: 'team_label', pages: ROSTER_PAGES }),
  Object.freeze({ field: 'total_score', pages: Object.freeze(['standings']) }),
  Object.freeze({ field: 'published_battle_score', pages: Object.freeze(['battle_scores']) }),
  Object.freeze({ field: 'published_round_score', pages: Object.freeze(['round_scores']) }),
]);

export function visiblePublicStandingFields({ pageIds = [], publicFieldIds = [] } = {}) {
  const pages = new Set(Array.isArray(pageIds) ? pageIds : []);
  const fields = new Set(Array.isArray(publicFieldIds) ? publicFieldIds : []);
  return STANDING_COLUMNS
    .filter(({ field, pages: requiredPages }) => fields.has(field) && requiredPages.some((page) => pages.has(page)))
    .map(({ field }) => field);
}

export function publicStandingColumns({ pageIds, publicFieldIds, values = {} } = {}) {
  const visible = new Set(visiblePublicStandingFields({ pageIds, publicFieldIds }));
  return STANDING_COLUMNS.filter(({ field }) => visible.has(field))
    .map(({ field }) => Object.freeze({ field, value: values[field] }));
}
