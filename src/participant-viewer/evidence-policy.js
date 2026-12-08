const LABELS = Object.freeze({
  personal_score: 'Personal Score screenshot',
  team_score: 'Team Score screenshot (includes Base XP)',
  detailed_report: 'Detailed Report screenshot',
  credits_xp: 'Credits and XP screenshot (Credits, Ship XP, Free XP)',
  replay: '.wowsreplay file',
  python_log: 'Score value from battle log',
});
const STATUS_LABELS = Object.freeze({ required: 'Required', optional: 'Optional', not_collected: 'Not collected' });
const SCREENSHOT_IDS = new Set(['personal_score', 'team_score', 'detailed_report', 'credits_xp']);

export function evidenceItemsForOccurrence(policy, occurrenceId = '') {
  if (!policy || !['tournament_wide', 'per_occurrence_override'].includes(policy.scope)) return null;
  if (policy.scope === 'tournament_wide') return Array.isArray(policy.items) ? policy.items : null;
  if (typeof occurrenceId !== 'string' || !occurrenceId) return null;
  const occurrence = Array.isArray(policy.occurrences)
    ? policy.occurrences.find((item) => item?.gameId === occurrenceId)
    : null;
  return Array.isArray(occurrence?.items) ? occurrence.items : null;
}

export function allowsBattleEvidenceUpload(items) {
  return Array.isArray(items) && ['required', 'optional'].includes(items.find((item) => item?.id === 'replay')?.status);
}

export const allowsPairedReplayUpload = allowsBattleEvidenceUpload;

export function evidenceChecklistEntries(items) {
  if (!Array.isArray(items)) return Object.freeze([]);
  return Object.freeze(items.filter((item) => Object.hasOwn(LABELS, item?.id)).map((item) => Object.freeze({
    id: item.id,
    label: LABELS[item.id],
    status: STATUS_LABELS[item.status] || 'Not specified',
  })));
}

export function buildEvidencePolicyInstructions(policy, occurrenceId = '') {
  if (!policy || !['tournament_wide', 'per_occurrence_override'].includes(policy.scope)) {
    return 'No event-specific evidence checklist is available. Contact the Tournament Administrator before submitting a result.';
  }
  const items = evidenceItemsForOccurrence(policy, occurrenceId);
  if (!items) return 'Select the scheduled game occurrence to see its Required, Optional, and Not collected evidence choices. Do not submit files for an occurrence until its checklist is selected.';
  const title = policy.scope === 'tournament_wide' ? 'Tournament-wide evidence checklist' : 'Evidence checklist for the selected game';
  const entries = evidenceChecklistEntries(items).map((item) => `- ${item.label}: ${item.status}`);
  const evidenceNote = 'Send an allowed replay separately. Use the private score form for required values. Full battle logs are not accepted.';
  return `${title}\n${entries.length ? entries.join('\n') : '- No evidence choices were published.'}\n\n${evidenceNote}\nScreenshots, when collected, are sent separately to the private intake and are not processed by OCR.`;
}

export function hasScreenshotEvidenceChoice(items) {
  return Array.isArray(items) && items.some((item) => SCREENSHOT_IDS.has(item?.id) && ['required', 'optional'].includes(item.status));
}
