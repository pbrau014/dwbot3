const BETA_QUESTION_CHOICE_ALLOWLIST = Object.freeze({
  event_shape: Object.freeze(['one_night_pilot']),
  schedule_pattern: Object.freeze(['single_date']),
  phase_profile: Object.freeze(['pilot_only']),
  side_prizes_enabled: Object.freeze(['no']),
  participant_viewer_sync_methods: Object.freeze(['signed_update', 'live_gateway']),
});

const BETA_HIDDEN_QUESTION_IDS = new Set(['streaming_enabled']);
const BETA_HIDDEN_SCREEN_IDS = new Set([
  'streaming',
]);
const BETA_UNAVAILABLE_SCREEN_IDS = new Set([
  'season-structure', 'scoring-side-prizes', 'scoring-coefficients-grand', 'streaming',
]);

/** Returns false for preserved options that are outside the current pilot beta. */
export function isBetaQuestionOptionAvailable(questionId, option) {
  if (!option || option.hiddenByPolicy === true || option.availability === 'unavailable') return false;
  const allowed = BETA_QUESTION_CHOICE_ALLOWLIST[questionId];
  return !allowed || allowed.includes(option.id);
}

export function isBetaQuestionVisible(questionId) {
  return !BETA_HIDDEN_QUESTION_IDS.has(questionId);
}

export function isBetaQuestionScreenVisible(screenId) {
  return !BETA_HIDDEN_SCREEN_IDS.has(screenId);
}

export function isBetaQuestionScreenAvailable(screenId) {
  return !BETA_UNAVAILABLE_SCREEN_IDS.has(screenId);
}

/** The single-night pilot supports Discord uploads and a gated read-only viewer gateway or signed snapshots. */
export const PILOT_BETA_ROUTE = Object.freeze({
  participantUpload: 'discord_slash_command_attachment',
  participantUpdates: 'owner_local_read_only_gateway_or_signed_file_or_text_import',
  replayForwardingChannel: 'unavailable',
  participantBrowserRelay: 'unavailable',
  liveReaderGateway: 'owner_local_read_only_gateway',
  directWindowsScriptExecution: 'unavailable',
});

export function projectBetaQuestionScreen(screen) {
  if (!screen || !isBetaQuestionScreenVisible(screen.id)) return null;
  const visibleQuestions = screen.questions.filter((question) => isBetaQuestionVisible(question.id));
  return visibleQuestions.length === screen.questions.length ? screen : Object.freeze({
    ...screen, questions: Object.freeze(visibleQuestions),
  });
}
