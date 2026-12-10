const RECONCILABLE_FIELDS = new Set(['damage', 'kills', 'credits', 'freeXp']);

const ERROR_LABELS = Object.freeze({
  source_comparison_acknowledgement_required: 'Confirm that you compared this candidate with the participant, event occurrence, and available evidence before reconciling.',
  candidate_ambiguous: 'Multiple mapped candidates exist; resolve the ambiguity first.',
  candidate_conflicts_with_claim: 'A participant claim differs; resolve it through claim review first.',
  candidate_conflicts_with_field: 'The current field conflicts or is already attributed to another source; use the correction review path.',
  metric_not_collected: 'The host did not select this metric for collection.',
  python_log_not_collected: 'The event evidence policy does not collect both replay and python.log.',
  occurrence_link_required: 'Link this submission to its configured event occurrence first.',
  training_reward_not_collected: 'Training Battle reward metrics are not collected.',
  replay_evidence_missing: 'The source replay is no longer retained for this submission.',
  python_log_evidence_missing: 'The matching python.log evidence is missing, deleted, or no longer matches its stored hash.',
  stale_event_configuration: 'The event configuration changed; reload the current evidence and review again.',
});

export function renderAdminPythonLogCandidateReconciliation(evidence, {
  target,
  document = target?.ownerDocument || globalThis.document,
  requestJson,
  onUpdated = () => {},
} = {}) {
  if (!target || !document || typeof requestJson !== 'function') throw new Error('The administrator candidate review view needs a target, document, and local request function.');
  target.replaceChildren();
  const record = Array.isArray(evidence?.reconciliations) ? evidence.reconciliations.at(-1) : null;
  const candidates = Array.isArray(evidence?.pythonLogCandidates) ? evidence.pythonLogCandidates : [];
  if (!record || typeof record.recordId !== 'string' || !candidates.length) return;

  const heading = document.createElement('h4'); heading.textContent = 'Review mapped python.log fields'; target.append(heading);
  const help = document.createElement('p'); help.className = 'help';
  help.textContent = 'Select a candidate only after matching its submission, participant, and in-game evidence. DWBOT will reject multiple candidates, a conflicting participant claim, a conflicting field value, or a stale event configuration. This action records an audited field selection; it does not calculate or publish a score.';
  target.append(help);

  const fields = new Map((Array.isArray(record.fields) ? record.fields : []).map((field) => [field.fieldName, field]));
  for (const candidate of candidates.slice(0, 20)) {
    if (candidate.status !== 'mapped' || !RECONCILABLE_FIELDS.has(candidate.fieldCode) ||
        typeof candidate.candidateId !== 'string' || candidate.value === undefined) continue;
    const field = fields.get(candidate.fieldCode);
    const card = document.createElement('section'); card.className = 'screenshot-review-item';
    const title = document.createElement('h5'); title.textContent = `${candidate.fieldCode} · python.log candidate ${candidate.value} ${candidate.unit || ''}`.trim();
    const current = document.createElement('p'); current.textContent = `Current reconciled value: ${field?.selectedValue == null ? 'absent' : field.selectedValue} · state ${field?.reviewState || 'not present'}`;
    if (field?.selectedPythonLogCandidateId === candidate.candidateId) {
      const selected = document.createElement('p'); selected.className = 'help'; selected.textContent = 'Selected source: this python.log candidate. The selection is part of the reconciled record and its audit history.';
      card.append(title, current, selected); target.append(card); continue;
    }
    if (field?.selectedPythonLogCandidateId) {
      const selected = document.createElement('p'); selected.className = 'help'; selected.textContent = 'Another python.log candidate is already selected for this field. Use the administrator correction path to change it.';
      card.append(title, current, selected); target.append(card); continue;
    }
    const form = document.createElement('form');
    const acknowledgeLabel = document.createElement('label'); acknowledgeLabel.className = 'checkbox-row';
    const acknowledge = document.createElement('input'); acknowledge.type = 'checkbox'; acknowledge.required = true;
    acknowledgeLabel.append(acknowledge, document.createTextNode(' I compared this candidate with the participant, event occurrence, and available evidence.'));
    const reason = document.createElement('textarea'); reason.required = true; reason.maxLength = 500; reason.rows = 2;
    reason.setAttribute('aria-label', `Reason for ${candidate.fieldCode} candidate selection`); reason.placeholder = 'Record the evidence comparison and selection reason.';
    const save = document.createElement('button'); save.type = 'submit'; save.textContent = 'Reconcile this field';
    const status = document.createElement('p'); status.className = 'help'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    form.append(acknowledgeLabel, reason, save, status);
    form.addEventListener('submit', async (event) => {
      event.preventDefault(); save.disabled = true; status.textContent = 'Saving the audited field selection…';
      try {
        const result = await requestJson(`/api/python-log-candidates/${encodeURIComponent(candidate.candidateId)}/reconcile`, {
          method: 'POST', body: JSON.stringify({ recordId: record.recordId, fieldName: candidate.fieldCode, reason: reason.value.trim(), sourceComparisonReviewed: acknowledge.checked }),
        });
        status.textContent = result.reused ? 'This candidate was already selected.' : 'Candidate selected. The affected score is stale until the full round is recalculated; publication remains a separate action.';
        try {
          const updated = await requestJson('/api/submissions/' + encodeURIComponent(evidence.submission.submissionId) + '/evidence');
          await onUpdated(updated);
        } catch {
          status.textContent += ' The selection was saved, but the evidence view could not refresh. Reload this submission to confirm its current state.';
        }
      } catch (error) {
        status.textContent = ERROR_LABELS[error?.message] || 'Selection was not saved. Check the event administrator role and candidate mapping.';
        save.disabled = false;
      }
    });
    card.append(title, current, form); target.append(card);
  }
}
