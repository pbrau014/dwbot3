const ALLOWED_REWARD_METRICS = new Set(['credits', 'ship_xp', 'free_xp']);
const SHA256 = /^[a-f0-9]{64}$/;

function amount(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(label + ' must be a non-negative safe integer.');
  return value;
}

function provenance(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' provenance is required.');
  if (typeof value.battleKey !== 'string' || !value.battleKey.trim() || value.battleKey.length > 120 ||
      typeof value.clientBuild !== 'string' || !value.clientBuild.trim() || value.clientBuild.length > 80 ||
      typeof value.sourceKind !== 'string' || !['python_log', 'result_screenshot', 'administrator_entry'].includes(value.sourceKind) ||
      typeof value.sha256 !== 'string' || !SHA256.test(value.sha256) ||
      typeof value.sourcePath !== 'string' || !value.sourcePath.trim() || value.sourcePath.length > 240 ||
      (value.sourceKind === 'result_screenshot' && (typeof value.actorIdentity !== 'string' || !value.actorIdentity.trim() || value.actorIdentity.length > 120))) {
    throw new Error(label + ' provenance is invalid.');
  }
  return Object.freeze({
    battleKey: value.battleKey,
    clientBuild: value.clientBuild,
    sourceKind: value.sourceKind,
    sha256: value.sha256,
    sourcePath: value.sourcePath,
    actorIdentity: value.actorIdentity ?? null,
  });
}

/**
 * Derive a displayed "Received for the Battle" component only when the exact
 * same-battle total and complete additive modifier line have confirmed semantics.
 * This arithmetic does not recover a generic server-side base value.
 */
export function deriveReceivedForBattleDisplayCandidate({
  metric,
  loggedModifiedAmount,
  modifierAmounts,
  modifierComponentsComplete = false,
  componentSemanticsConfirmed = false,
  amountSource,
  modifierSource,
  excludesSpending = false,
} = {}) {
  if (!ALLOWED_REWARD_METRICS.has(metric)) throw new Error('Reward metric is not supported.');
  const loggedAmount = amount(loggedModifiedAmount, 'Logged modified amount');
  if (!Array.isArray(modifierAmounts) || modifierAmounts.length > 100) throw new Error('Modifier amounts must be a bounded list.');
  const modifiers = modifierAmounts.map((value, index) => amount(value, 'Modifier amount ' + (index + 1)));
  const amountEvidence = provenance(amountSource, 'Logged amount');
  const modifierEvidence = provenance(modifierSource, 'Modifier total');
  if (amountEvidence.battleKey !== modifierEvidence.battleKey || amountEvidence.clientBuild !== modifierEvidence.clientBuild) {
    throw new Error('The amount and modifiers must come from the same matched battle and client build.');
  }
  if (modifierComponentsComplete !== true || excludesSpending !== true || componentSemanticsConfirmed !== true) {
    return Object.freeze({
      status: 'unresolved', metric, loggedModifiedAmount: loggedAmount,
      modifierAmounts: Object.freeze(modifiers), displayComponentCandidate: null,
      reason: modifierComponentsComplete !== true ? 'modifier_components_incomplete' :
        excludesSpending !== true ? 'spending_not_excluded' : 'component_semantics_unconfirmed',
      amountSource: amountEvidence, modifierSource: modifierEvidence,
    });
  }
  const modifierTotal = modifiers.reduce((sum, value) => {
    const next = sum + value;
    if (!Number.isSafeInteger(next)) throw new Error('Modifier total exceeds the supported numeric range.');
    return next;
  }, 0);
  if (modifierTotal > loggedAmount) {
    return Object.freeze({
      status: 'invalid', metric, loggedModifiedAmount: loggedAmount,
      modifierAmounts: Object.freeze(modifiers), modifierTotal, displayComponentCandidate: null,
      reason: 'modifier_total_exceeds_logged_amount', amountSource: amountEvidence, modifierSource: modifierEvidence,
    });
  }
  return Object.freeze({
    status: 'derived_candidate', metric, loggedModifiedAmount: loggedAmount,
    modifierAmounts: Object.freeze(modifiers), modifierTotal,
    displayComponentCandidate: loggedAmount - modifierTotal,
    candidateLabel: 'received_for_the_battle_display_candidate',
    formula: 'logged_displayed_total - complete_displayed_modifiers',
    derivedMeaning: 'sample_scoped_display_line_only_not_a_generic_base_reward',
    scoreEligible: false,
    reason: 'arithmetic_candidate_requires_separate_field_mapping_and_event_policy',
    amountSource: amountEvidence, modifierSource: modifierEvidence,
  });
}
