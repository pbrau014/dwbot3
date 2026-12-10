const ACTIVE_BETA_EVENT_FORMATS = new Set(['pilot', 'four_night_beta']);

export function isBetaEventAvailable(format) {
  return ACTIVE_BETA_EVENT_FORMATS.has(format);
}
