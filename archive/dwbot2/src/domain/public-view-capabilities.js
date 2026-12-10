export const PUBLIC_VIEW_PAGES = Object.freeze([
  'event_overview', 'event_schedule', 'team_roster', 'standings', 'battle_scores', 'round_scores', 'awards',
]);

export const PUBLIC_VIEW_FIELDS = Object.freeze([
  'event_name', 'event_status', 'event_timezone', 'scheduled_at', 'phase_name',
  'team_label', 'player_display_name', 'overall_standing', 'total_score', 'published_battle_score', 'published_round_score', 'public_award_details',
]);

export function isPublicViewSelectionSupported(questionId, choiceId) {
  if (questionId === 'participant_view_pages') return PUBLIC_VIEW_PAGES.includes(choiceId);
  if (questionId === 'participant_public_fields') return PUBLIC_VIEW_FIELDS.includes(choiceId);
  return true;
}
