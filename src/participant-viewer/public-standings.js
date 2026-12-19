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

export function formatScore(value) {
  if (!Number.isSafeInteger(value)) return '—';
  const digits=String(Math.abs(value)).padStart(7,'0');
  return (value<0?'-':'')+digits.slice(0,-6)+'.'+digits.slice(-6);
}

export function submissionScore(item) {
  if (item.scoreStatus==='current' && Number.isSafeInteger(item.totalMicrounits))
    return 'Score '+formatScore(item.totalMicrounits);
  return item.scoreStatus==='needs_review'?'Score needs review':'No current score';
}

export function standingColumns(view,row) {
  const battles=row.battleScores?.map(item=>formatScore(item.scoreMicrounits)).join(' · ');
  const rounds=row.roundScores?.map(item=>'Round '+item.roundNumber+': '+formatScore(item.scoreMicrounits)).join(' · ');
  return publicStandingColumns({...view,values:{
    overall_standing:row.rank??'—',player_display_name:row.displayName??'—',team_label:row.team??'—',
    total_score:formatScore(row.scoreTotalMicrounits),published_battle_score:battles||'—',
    published_round_score:rounds||'—',
  }});
}
