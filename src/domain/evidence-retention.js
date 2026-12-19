const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const OPEN_HOLDS = new Set(['appeal', 'dispute', 'review', 'scoring', 'preservation']);

const REPLAY_RETENTION = Object.freeze({
  '48_hours_minimum': { clock: 'battle', durationMs: 48 * HOUR_MS },
  '7_days_after_result': { clock: 'result', durationMs: 7 * DAY_MS },
  '30_days_after_result': { clock: 'result', durationMs: 30 * DAY_MS },
  '90_days_after_result': { clock: 'result', durationMs: 90 * DAY_MS },
});

const LOG_RETENTION = Object.freeze({
  '48_hours_after_resolution': 48 * HOUR_MS,
  '7_days_after_resolution': 7 * DAY_MS,
  '30_days_after_resolution': 30 * DAY_MS,
  '90_days_after_resolution': 90 * DAY_MS,
});
const APPEAL_CHOICES = new Set(['one_hour_after_last_game', 'no_fixed_window', '24_hours', '48_hours', '7_days', '14_days']);

function exactUtc(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new Error(`${label} must be a normalized UTC timestamp.`);
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) throw new Error(`${label} must be a valid normalized UTC timestamp.`);
  return time;
}

/**
 * Calculate an evidence expiry candidate from a reviewed host policy.
 * This pure function never persists an expiry or authorizes deletion.
 */
export function calculateEvidenceExpiry({
  evidenceType,
  policy,
  battleAt = null,
  resultPostedAt = null,
  finalResolutionAt = null,
  openHolds = [],
} = {}) {
  if (!['replay', 'participant_screenshot', 'participant_python_log'].includes(evidenceType)) return Object.freeze({ status: 'unsupported_evidence_type', expiryAt: null, blockers: Object.freeze(['unsupported_evidence_type']) });
  if (!policy || policy.status !== 'host_selected_draft_policy_not_enforced' || policy.automaticDeletionEnabled !== false) {
    return Object.freeze({ status: 'policy_unresolved', expiryAt: null, blockers: Object.freeze(['policy_not_reviewed_or_enforced']) });
  }
  if (!APPEAL_CHOICES.has(policy.appealWindow?.choiceId)) {
    return Object.freeze({ status: 'policy_unresolved', expiryAt: null, blockers: Object.freeze(['appeal_window_choice_unrecognized']) });
  }
  if (!Array.isArray(openHolds) || openHolds.some((hold) => !OPEN_HOLDS.has(hold))) throw new Error('Evidence retention hold list is invalid.');
  if (openHolds.length) return Object.freeze({ status: 'held', expiryAt: null, blockers: Object.freeze([...new Set(openHolds)].sort()) });

  const choice = evidenceType === 'replay' ? policy.replay?.choiceId :
    evidenceType === 'participant_screenshot' ? (policy.participantLogScoreRetention??policy.participantPythonLog)?.choiceId : policy.participantPythonLog?.choiceId;
  if (choice === 'custom') return Object.freeze({ status: 'policy_unresolved', expiryAt: null, blockers: Object.freeze(['custom_duration_requires_validated_rule']) });

  let expiryMs;
  if (evidenceType === 'replay') {
    const selected = REPLAY_RETENTION[choice];
    if (!selected) return Object.freeze({ status: 'policy_unresolved', expiryAt: null, blockers: Object.freeze(['replay_retention_choice_unrecognized']) });
    const battleMs = exactUtc(battleAt, 'Battle time');
    const selectedClockMs = selected.clock === 'battle' ? battleMs : exactUtc(resultPostedAt, 'Result-posted time');
    const governingFloorMs = battleMs + 48 * HOUR_MS;
    const selectedExpiryMs = selectedClockMs + selected.durationMs;
    const resolvedMs = exactUtc(finalResolutionAt, 'Final appeal/dispute resolution time');
    expiryMs = Math.max(governingFloorMs, selectedExpiryMs, resolvedMs);
  } else {
    const durationMs = LOG_RETENTION[choice];
    if (!durationMs) return Object.freeze({ status: 'policy_unresolved', expiryAt: null, blockers: Object.freeze(['python_log_retention_choice_unrecognized']) });
    expiryMs = exactUtc(finalResolutionAt, 'Final appeal/dispute resolution time') + durationMs;
  }

  return Object.freeze({ status: 'calculated_not_enforced', expiryAt: new Date(expiryMs).toISOString(), blockers: Object.freeze([]) });
}
