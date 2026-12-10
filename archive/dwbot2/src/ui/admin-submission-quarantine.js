const route = '/api/admin/submission-quarantine';

export function mountSubmissionQuarantine({ root, requestJson, setStatus, explainError, formState }) {
  const document = root.ownerDocument;
  const field = id => document.getElementById(id);
  const form = field('submission-quarantine-form');
  const submissionId = field('submission-quarantine-id');
  const reason = field('submission-quarantine-reason');
  const results = field('submission-quarantine-results');
  const refresh = field('submission-quarantine-refresh');
  const find = field('submission-quarantine-find');
  let enabled = false;
  let busy = false;
  let activeItems = [];

  const status = (message, state) => setStatus('submission-quarantine-status', message, state);

  function updateControls() {
    for (const control of [refresh, find, ...form.elements, ...results.querySelectorAll('button')]) control.disabled = !enabled || busy;
  }

  function paint({ items, hasMore }) {
    activeItems = items;
    results.replaceChildren();
    for (const item of activeItems) {
      const row = document.createElement('li');
      const id = document.createElement('strong');
      id.textContent = item.submissionId;
      const summary = document.createElement('p');
      summary.textContent = `${new Date(item.quarantinedAt).toLocaleString()} · ${item.reason}`;
      const undo = document.createElement('button');
      undo.type = 'button';
      undo.className = 'button secondary';
      undo.dataset.quarantineId = item.quarantineId;
      undo.textContent = 'Undo quarantine';
      undo.setAttribute('aria-label', `Undo quarantine for submission ${item.submissionId}`);
      row.append(id, summary, undo);
      results.append(row);
    }
    status(hasMore ? 'Showing the 50 most recent quarantines. Enter a submission ID to find another.'
      : activeItems.length ? `${activeItems.length} ${activeItems.length === 1 ? 'submission in quarantine' : 'submissions in quarantine'}.`
        : 'No active quarantines found.');
  }

  async function load(id) {
    const url = id ? route + '?' + new URLSearchParams({ submissionId: id }) : route;
    paint(await requestJson(url));
  }

  async function run(task, message) {
    if (busy || !enabled) return;
    busy = true;
    updateControls();
    status(message);
    try { await task(); }
    catch (error) { status(explainError(error.message, 'Refresh the quarantine list to check the saved state. If it stays unavailable, reopen DWBOT.'), 'error'); }
    finally { busy = false; updateControls(); }
  }

  async function mutate(body, message) {
    await requestJson(route, { method: 'POST', body: JSON.stringify(body) });
    if (body.action === 'quarantine') form.reset();
    try { await load(); status(message, 'success'); }
    catch {
      paint({ items: [], hasMore: false });
      status(message + ' Select Refresh quarantine to reload the list.', 'warning');
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!reason.value.trim()) {
      formState.showFieldError(reason, 'Explain why this submission needs review.');
      reason.focus();
      return;
    }
    const body = { action: 'quarantine', submissionId: submissionId.value.trim(), reason: reason.value.trim() };
    void run(() => mutate(body, 'Submission quarantined. Its evidence is protected from cleanup while you review it.'), 'Placing the submission in quarantine…');
  });
  refresh.addEventListener('click', () => { void run(() => load(), 'Loading quarantined submissions…'); });
  find.addEventListener('click', () => {
    if (submissionId.reportValidity()) void run(() => load(submissionId.value.trim()), 'Looking up the submission…');
  });
  root.addEventListener('toggle', () => {
    if (root.open) void run(() => load(), 'Loading quarantined submissions…');
  });

  async function undo(item) {
    if (!item || busy || !enabled) return false;
    await run(() => mutate({ action: 'undo', submissionId: item.submissionId, quarantineId: item.quarantineId },
      'Quarantine undone. Review protection from this quarantine has ended.'), 'Undoing submission quarantine…');
    if (!results.contains(document.activeElement) && document.activeElement === document.body && root.open) refresh.focus();
    return true;
  }
  results.addEventListener('click', event => {
    const button = event.target.closest('button[data-quarantine-id]');
    if (button) void undo(activeItems.find(item => item.quarantineId === button.dataset.quarantineId));
  });
  return Object.freeze({
    openFor(id) {
      if (!enabled || busy) return;
      if (submissionId.value !== id) {
        if (!formState.confirmDiscard(form)) return;
        form.reset();
        submissionId.value = id;
      }
      root.open = true;
      root.querySelector('summary').scrollIntoView({ block: 'nearest' });
      root.querySelector('summary').focus({ preventScroll: true });
      void run(() => load(id), 'Looking up the submission…');
    },
    setEnabled(value) {
      const opening = value && !enabled && root.open;
      enabled = value;
      updateControls();
      if (opening) void run(() => load(), 'Loading quarantined submissions…');
    },
    undoAt(target) {
      if (!enabled || busy || !root.open || !root.contains(target) || !activeItems.length) return false;
      const quarantineId = target.closest?.('button[data-quarantine-id]')?.dataset.quarantineId;
      void undo(activeItems.find(item => item.quarantineId === quarantineId) || activeItems[0]);
      return true;
    },
  });
}
