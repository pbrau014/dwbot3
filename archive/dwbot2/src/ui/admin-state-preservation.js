const trackedForms = '#event-form, #publication-form, #preserve-evidence-form, #admin-roster-link-form, ' +
  '#governance-form, #admin-event-closeout-form, #admin-event-progression-form, #admin-correction-form, #submission-quarantine-form, #admin-submission-hold-form, #participation-limits-form, ' +
  '#admin-event-schedule-form, #admin-event-archive-form, #log-result-approval, #log-assignment-replacement, ' +
  'form[data-occurrence-evidence-policy], form[data-scoring-coefficient-round], form[data-phase-pool-phase], form[data-game-transition], form[data-scoring-time-game], form[data-activate-event-configuration]';
const editableFields = 'input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea';
const standaloneFields = '#completion-lead, #fixture-reason, #fixture-late-entry-id, #admin-fixture-setup-reason, #fixture-rules-reference, #fixture-roster-mode, #fixture-policy-json, #fixture-group-map, #fixture-rule-confirm, [data-fixture-draft]';

export function mountAdminStatePreservation({ root, requestJson, confirm, setStatus }) {
  const document = root.ownerDocument;
  const initial = new Map();
  const errors = new Map();
  const panels = new Map([
    ['health', root.querySelector('.admin-health-details')],
    ['governance', root.querySelector('#governance-panel')],
    ['submission-quarantine', root.querySelector('#submission-quarantine')],
  ]);
  const savedPanels = new Map();
  const pendingPanels = new Map();
  const writingPanels = new Set();
  let preferencesReady = false;
  let preferencesLoading;

  const value = field => field.matches('[type=checkbox], [type=radio]') ? field.checked : field.value;
  const tracked = field => field.matches?.(editableFields) && !field.readOnly &&
    !field.matches('#publication-event') && (field.matches(standaloneFields) || field.form?.matches(trackedForms));
  const isDirty = (scope = root) => {
    let dirty=false;
    for (const [field,baseline] of initial) {
      if (!root.contains(field)) { initial.delete(field); clearFieldError(field); }
      else if(scope.contains(field)&&value(field)!==baseline)dirty=true;
    }
    return dirty;
  };

  function clearFieldError(field) {
    const error = errors.get(field);
    if (!error) return;
    error.remove();
    const ids = (field.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== error.id);
    if (ids.length) field.setAttribute('aria-describedby', ids.join(' '));
    else field.removeAttribute('aria-describedby');
    field.removeAttribute('aria-invalid');
    errors.delete(field);
  }

  function showFieldError(field, message) {
    if (!field.id) return;
    let error = errors.get(field);
    if (!error) {
      error = document.createElement('p');
      error.id = field.id + '-validation';
      error.className = 'help';
      error.dataset.state = 'error';
      error.setAttribute('role', 'status');
      field.after(error);
      errors.set(field, error);
      field.setAttribute('aria-describedby', [field.getAttribute('aria-describedby'), error.id].filter(Boolean).join(' '));
    }
    field.setAttribute('aria-invalid', 'true');
    error.textContent = message;
  }

  function clean(scope) {
    for (const field of initial.keys()) if (scope.contains(field)) initial.delete(field);
    for (const field of errors.keys()) if (scope.contains(field)) clearFieldError(field);
  }

  function remember(field) {
    if (tracked(field) && !initial.has(field)) initial.set(field, value(field));
  }

  function beforeEdit(event) {
    remember(event.target);
  }

  function afterEdit(event) {
    const field = event.target;
    if (tracked(field) && !initial.has(field)) {
      const baseline = field.matches('[type=checkbox], [type=radio]') ? field.defaultChecked
        : field.matches('select') ? (Array.from(field.options).find(option => option.defaultSelected) || field.options[0])?.value || ''
          : field.defaultValue;
      initial.set(field, baseline);
    }
    clearFieldError(field);
  }

  root.addEventListener('focusin', beforeEdit);
  root.addEventListener('beforeinput', beforeEdit);
  root.addEventListener('input', afterEdit);
  root.addEventListener('change', afterEdit);
  root.addEventListener('reset', event => clean(event.target));
  root.addEventListener('invalid', event => showFieldError(event.target, event.target.validationMessage), true);

  async function persistPanel(panel) {
    if (writingPanels.has(panel)) return;
    writingPanels.add(panel);
    try {
      while (pendingPanels.has(panel)) {
        const expanded = pendingPanels.get(panel);
        pendingPanels.delete(panel);
        if (savedPanels.get(panel) === expanded) continue;
        await requestJson('/api/admin/interface-preferences', { method: 'PUT', body: JSON.stringify({ panel, expanded }) });
        savedPanels.set(panel, expanded);
      }
      setStatus('admin-interface-preferences-status', '');
    } catch {
      setStatus('admin-interface-preferences-status', 'The panel setting could not be saved. Reopen Administration or toggle the panel again to retry.', 'warning');
    } finally {
      writingPanels.delete(panel);
    }
  }

  for (const [panel, detail] of panels) {
    detail.addEventListener('toggle', () => {
      if (!preferencesReady) return;
      pendingPanels.set(panel, detail.open);
      void persistPanel(panel);
    });
  }

  async function loadPanels() {
    if (preferencesReady || preferencesLoading) return preferencesLoading;
    const initialStates = new Map([...panels].map(([panel, detail]) => [panel, detail.open]));
    preferencesLoading = requestJson('/api/admin/interface-preferences').then(result => {
      preferencesReady = true;
      for (const [panel, detail] of panels) {
        const expanded = result.panels?.[panel];
        savedPanels.set(panel, typeof expanded === 'boolean' ? expanded : initialStates.get(panel));
        if (detail.open === initialStates.get(panel)) {
          if (typeof expanded === 'boolean') detail.open = expanded;
        } else {
          pendingPanels.set(panel, detail.open);
          void persistPanel(panel);
        }
      }
      setStatus('admin-interface-preferences-status', '');
    }).catch(() => {
      setStatus('admin-interface-preferences-status', 'Panel settings could not be loaded. Reopen Administration to retry.', 'warning');
    }).finally(() => { preferencesLoading = undefined; });
    return preferencesLoading;
  }

  return Object.freeze({ clean, isDirty, remember, showFieldError, loadPanels,
    confirmDiscard: scope => !isDirty(scope) || confirm('Discard the unsaved changes in this form?') });
}
