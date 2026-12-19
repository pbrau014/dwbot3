const MAX_VISIBLE_CLAIMS = 100;

function text(value) {
  return value == null ? '' : String(value);
}

function label(value) {
  return text(value).replaceAll('_', ' ');
}

function addOption(document, select, name, value, disabled = false) {
  const option = document.createElement('option');
  option.textContent = name;
  option.value = value;
  option.disabled = disabled;
  select.add(option);
}

export function renderAdminManualClaimReview(target, items, {
  document = target?.ownerDocument || globalThis.document,
  requestJson,
  onSaved = async () => {},
} = {}) {
  if (!target || !document || typeof requestJson !== 'function') throw new Error('The administrator claim review view needs a target, document, and local request function.');
  target.replaceChildren();
  const claims = Array.isArray(items) ? items.slice(0, MAX_VISIBLE_CLAIMS) : [];
  if (!claims.length) {
    const empty = document.createElement('p'); empty.className = 'help empty-state';
    empty.textContent = 'No claims await review. Reload the queue after participants submit scores.';
    target.append(empty);
  }
  for (const item of claims) {
    const metricCode = text(item?.metricCode);
    const card = document.createElement('section'); card.className = 'screenshot-review-item';
    if(card.dataset)card.dataset.claimId=text(item?.claimId);
    const heading = document.createElement('h4'); heading.textContent = `${text(item?.eventCode)} · ${text(item?.participantName)} · ${label(metricCode)}`;
    const shownValue = item?.value && typeof item.value === 'object' ? JSON.stringify(item.value) : text(item?.value);
    const detail = document.createElement('p'); detail.textContent = `${shownValue} ${text(item?.unit)} · ${label(item?.evidenceState)} · participant reviewed source values ${item?.sourceReviewAcknowledged === true ? 'yes' : 'no'} · submitted ${text(item?.enteredAt)} · “${text(item?.participantReason)}”`;
    const candidate = item?.sourceCandidate && typeof item.sourceCandidate === 'object' ? item.sourceCandidate : { status: 'unavailable', value: null, unit: item?.unit };
    const requiresSourceReview = item.directManual === true || ['mapped', 'missing', 'invalid', 'conflicting', 'multiple_candidates'].includes(candidate.status);
    const sourceReview = document.createElement('p'); sourceReview.className = 'help';
    if (item.directManual) {
      sourceReview.textContent = 'Compare this manually entered value with the matching battle evidence before scoring.';
    } else if (typeof item.readerEvidenceVerified === 'boolean') {
      sourceReview.textContent = item.readerEvidenceVerified
        ? 'Host evidence matches this Reader claim for the frozen occurrence. Confirm the comparison before saving.'
        : 'No verified host battle matches this Reader claim yet.';
    } else if (candidate.status === 'mapped') {
      const comparison = item?.sourceComparison === 'matches' ? 'matches' : item?.sourceComparison === 'differs' ? 'differs' : 'cannot be compared';
      const caveat = metricCode === 'credits' ? ' Logged Credits may include modifiers and can differ from the Credits and XP screen.' :
        metricCode === 'ship_xp' ? ' Ship XP is not Base XP.' : metricCode === 'freeXp' ? ' Free XP is separate from Ship XP and Base XP.' : '';
      sourceReview.textContent = `python.log candidate: ${text(candidate.value)} ${text(candidate.unit)}; participant claim ${comparison} from the log candidate.${caveat} Compare the correct in-game screen and evidence before deciding; neither value is selected automatically.`;
    } else if (candidate.status === 'not_mapped') {
      sourceReview.textContent = metricCode === 'base_xp' ? 'python.log candidate: no direct Base XP mapping. Base XP must be checked against Team Score when required; Ship XP is a separate value.' : 'python.log candidate: no direct mapping for this claim.';
    } else if (candidate.status === 'multiple_candidates') {
      sourceReview.textContent = 'python.log candidate: multiple matching candidates exist. Resolve their source evidence before deciding; DWBOT did not select one.';
    } else if (['missing', 'invalid', 'conflicting'].includes(candidate.status)) {
      sourceReview.textContent = `python.log candidate: ${candidate.status}; no numeric comparison is available. Review the source evidence and participant entry.`;
    } else {
      sourceReview.textContent = 'python.log candidate: no mapped candidate is available for this submission. Review the participant entry against the required evidence.';
    }
    const evidence = document.createElement('p'); evidence.className = 'help';
    const screenshotLabel = item?.requiredScreenshotKind === 'team_score' ? 'Team Score' : item?.requiredScreenshotKind === 'detailed_report' ? 'Detailed Report' : 'Credits and XP';
    evidence.textContent = typeof item.readerEvidenceVerified === 'boolean' ? 'The review uses the host result and its existing assignment.' : item?.screenshotRequired ? (item?.acceptedScreenshot ? `Required ${screenshotLabel} screenshot has been accepted.` : `A required ${screenshotLabel} screenshot must be accepted before this claim can be accepted.`) : `No accepted ${screenshotLabel} screenshot is required by the current event policy.`;
    const state = document.createElement('p'); state.className = 'help';
    state.textContent = item?.reviewState === 'pending_review' ? 'Pending administrator decision. Claims do not affect scores before review.' : `${label(item?.reviewState)} by ${text(item?.reviewerIdentity)} at ${text(item?.reviewedAt)}. Source candidate comparison recorded: ${item?.sourceComparisonReviewed === true ? 'yes' : 'no'}. ${text(item?.reviewReason)}`;
    const trainingRule = item?.trainingRewardMustBeZero === true ? document.createElement('p') : null;
    if (trainingRule) {
      trainingRule.className = 'help';
      trainingRule.textContent = item?.trainingRewardViolation === true
        ? 'Training Battle rule: Credits, Ship XP, and Free XP are zero. This non-zero claim cannot be accepted. Reject it and request a corrected zero entry only if the event requires the record.'
        : 'Training Battle rule: Credits, Ship XP, and Free XP are zero. Keep them distinct from Base XP.';
    }
    const comparisonPanel = document.createElement('div'); comparisonPanel.className = 'claim-comparison';
    const comparisonState = candidate.status === 'mapped' && item?.sourceComparison === 'matches' ? 'match' :
      candidate.status === 'mapped' && item?.sourceComparison === 'differs' ? 'mismatch' : 'unavailable';
    comparisonPanel.setAttribute('data-state', comparisonState);
    const claimColumn = document.createElement('div'); claimColumn.className = 'claim-comparison-value';
    const claimLabel = document.createElement('strong'); claimLabel.textContent = 'Participant claim';
    const claimValue = document.createElement('p'); claimValue.textContent = `${shownValue} ${text(item?.unit)}`.trim();
    claimColumn.append(claimLabel, claimValue);
    const sourceColumn = document.createElement('div'); sourceColumn.className = 'claim-comparison-value';
    const sourceLabel = document.createElement('strong'); sourceLabel.textContent = item.directManual ? 'Battle evidence' : 'python.log candidate';
    const sourceValue = document.createElement('p'); sourceValue.textContent = candidate.status === 'mapped' ?
      `${text(candidate.value)} ${text(candidate.unit)}`.trim() : 'No comparable value';
    sourceColumn.append(sourceLabel, sourceValue);
    const comparisonLabel = document.createElement('p'); comparisonLabel.className = 'claim-comparison-state';
    comparisonLabel.textContent = comparisonState === 'match' ? 'Match — review still required' :
      comparisonState === 'mismatch' ? 'Mismatch — review both sources' : 'Comparison unavailable — review evidence';
    comparisonPanel.append(claimColumn, sourceColumn, comparisonLabel);
    card.append(heading, detail, sourceReview, evidence, ...(trainingRule ? [trainingRule] : []), state, comparisonPanel);
    if (item?.reviewState === 'pending_review') {
      const form = document.createElement('form');
      const choice = document.createElement('select'); choice.required = true; choice.setAttribute('aria-label', 'Claim decision');
      addOption(document, choice, 'Choose decision', '');
      const supplementalOnly = item?.scoreEligible === false || metricCode === 'ship_xp';
      const trainingRewardViolation = item?.trainingRewardViolation === true;
      const scoreOption = supplementalOnly
        ? { label: 'Accept as supplemental only (not scored)', value: 'accepted_supplemental', disabled: trainingRewardViolation }
        : { label: 'Accept as human-reviewed record field', value: 'accepted_for_score', disabled: trainingRewardViolation || item?.canAcceptForScore !== true };
      addOption(document, choice, scoreOption.label, scoreOption.value, scoreOption.disabled);
      if (!supplementalOnly) addOption(document, choice, 'Accept as supplemental only (not scored)', 'accepted_supplemental', trainingRewardViolation);
      addOption(document, choice, 'Reject claim', 'rejected');
      const reason = document.createElement('textarea'); reason.required = true; reason.maxLength = 500; reason.rows = 3;
      reason.placeholder = 'Explain the review decision.'; reason.setAttribute('aria-label', 'Administrator reason for score claim decision');
      let sourceComparisonCheckbox = null;
      if (requiresSourceReview) {
        const sourceComparisonLabel = document.createElement('label'); sourceComparisonLabel.className = 'acknowledgement';
        sourceComparisonCheckbox = document.createElement('input'); sourceComparisonCheckbox.type = 'checkbox'; sourceComparisonCheckbox.required = !item.directManual;
        if (item.directManual) choice.addEventListener('change', () => {
          sourceComparisonCheckbox.required = choice.value === 'accepted_for_score';
        });
        sourceComparisonLabel.append(sourceComparisonCheckbox, document.createTextNode(item.directManual ? ' I checked this value against the matching battle evidence.' : ' I compared the participant claim with the available python.log evidence and the required in-game evidence. A difference does not select either value automatically.'));
        form.append(sourceComparisonLabel);
      }
      const save = document.createElement('button'); save.type = 'submit'; save.textContent = 'Save claim decision';
      const status = document.createElement('p'); status.className = 'help'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
      form.append(choice, reason, save, status);
      form.addEventListener('submit', async (event) => {
        event.preventDefault(); save.disabled = true; status.textContent = 'Saving administrator decision…';
        try {
          const result = await requestJson(`/api/participant-reward-claims/${encodeURIComponent(text(item?.claimId))}/review`, {
            method: 'POST', body: JSON.stringify({ decision: choice.value, reason: reason.value.trim(), sourceComparisonReviewed: sourceComparisonCheckbox?.checked === true }),
          });
          status.textContent = result?.refresh
            ? ({recalculated:'Claim accepted. Round recalculated and enabled publications queued.',current:'Claim accepted. Saved round score is current.'}[result.refresh.status] || 'Claim accepted. Check round readiness and retry the score refresh.')
            : result?.reviewState === 'accepted_for_score'
            ? (item.readerEvidenceVerified ? 'Reader claim verified against the existing assigned result.' : 'Claim accepted and appended as a human-reviewed field correction. The active scoring formula determines whether this field changes numeric points; reviewed report fields that the formula does not use will not change the total. To refresh the score, open Tournament administration → Events and rounds, check scoring readiness for the affected round, then choose Calculate and save. After the saved result is current, preview and confirm the tournament information refresh to publish updated standings.')
            : 'Claim decision saved; this claim did not change the score.';
        } catch (error) {
          status.textContent = error?.message === 'required_screenshot_not_accepted'
            ? 'Accept the matching required screenshot before accepting this claim.'
            : error?.message === 'source_candidate_review_required'
              ? 'Review the available python.log evidence and confirm the comparison before deciding this claim.'
              : 'Decision was not saved. Check administrator authorization and try again.';
          save.disabled = false;
          return;
        }
        try {
          await onSaved();
        } catch {
          status.textContent += ' The decision was saved, but the claim list could not refresh. Reload claims to confirm its updated status.';
        }
      });
      card.append(form);
    }
    target.append(card);
  }
  return claims.length;
}
