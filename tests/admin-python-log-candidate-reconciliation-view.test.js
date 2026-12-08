import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminPythonLogCandidateReconciliation } from '../src/ui/admin-python-log-candidate-reconciliation-view.js';

class Element {
  constructor(tagName) { this.tagName = tagName; this.children = []; this.listeners = new Map(); this.attributes = new Map(); this.disabled = false; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  set textContent(value) { this._textContent = String(value); this.children = []; }
  get textContent() { return [this._textContent || '', ...this.children.map((child) => child.textContent || '')].join(''); }
  find(predicate) { if (predicate(this)) return this; for (const child of this.children) { const found = child.find?.(predicate); if (found) return found; } return null; }
}

function fixture() {
  const target = new Element('div');
  const document = { createElement: (tagName) => new Element(tagName), createTextNode: (text) => ({ textContent: String(text) }) };
  const evidence = {
    submission: { submissionId: 'submission-1' },
    reconciliations: [{ recordId: 'record-1', fields: [
      { fieldName: 'damage', selectedValue: null, reviewState: 'missing' },
      { fieldName: 'kills', selectedValue: 1, reviewState: 'populated' },
      { fieldName: 'credits', selectedValue: null, reviewState: 'missing' },
      { fieldName: 'freeXp', selectedValue: null, reviewState: 'missing' },
    ] }],
    pythonLogCandidates: [
      { candidateId: 'candidate-damage', fieldCode: 'damage', value: 25607, unit: 'damage', status: 'mapped' },
      { candidateId: 'candidate-kills', fieldCode: 'kills', value: 2, unit: 'ships', status: 'mapped' },
      { candidateId: 'candidate-credits', fieldCode: 'credits', value: 99809, unit: 'credits', status: 'mapped' },
      { candidateId: 'candidate-free-xp', fieldCode: 'freeXp', value: 143, unit: 'free_xp', status: 'mapped' },
      { candidateId: 'candidate-ship-xp', fieldCode: 'ship_xp', value: 9016, unit: 'ship_xp', status: 'mapped' },
    ],
  };
  return { target, document, evidence };
}

test('admin reconciliation view presents only score-integrated mapped candidates with their exact values', () => {
  const { target, document, evidence } = fixture();
  renderAdminPythonLogCandidateReconciliation(evidence, { target, document, requestJson: async () => { throw new Error('not submitted'); } });
  const text = target.textContent;
  for (const expected of ['damage · python.log candidate 25607 damage', 'kills · python.log candidate 2 ships',
    'credits · python.log candidate 99809 credits', 'freeXp · python.log candidate 143 free_xp']) assert.ok(text.includes(expected), expected);
  assert.equal(text.includes('9016'), false, 'Ship XP remains evidence but has no score-candidate selection route');
  assert.equal((target.textContent.match(/Reconcile this field/g) || []).length, 4);
});

test('admin reconciliation submits explicit source comparison and reason, then reloads evidence', async () => {
  const { target, document, evidence } = fixture();
  const calls = []; let updatedEvidence = null;
  await renderAdminPythonLogCandidateReconciliation(evidence, {
    target, document,
    requestJson: async (url, options) => {
      calls.push([url, options]);
      if (options?.method === 'POST') return { reused: false };
      return { ...evidence, reconciliations: [{ ...evidence.reconciliations[0], fields: [
        { fieldName: 'damage', selectedValue: 25607, reviewState: 'populated', selectedPythonLogCandidateId: 'candidate-damage' },
      ] }] };
    },
    onUpdated: (value) => { updatedEvidence = value; },
  });
  const form = target.find((node) => node.tagName === 'form');
  const checkbox = target.find((node) => node.tagName === 'input');
  const reason = target.find((node) => node.tagName === 'textarea');
  const save = target.find((node) => node.tagName === 'button');
  checkbox.checked = true; reason.value = 'Matched to the same participant and occurrence.';
  await form.listeners.get('submit')({ preventDefault() {} });
  assert.equal(calls[0][0], '/api/python-log-candidates/candidate-damage/reconcile');
  assert.deepEqual(JSON.parse(calls[0][1].body), { recordId: 'record-1', fieldName: 'damage', reason: reason.value, sourceComparisonReviewed: true });
  assert.equal(calls[1][0], '/api/submissions/submission-1/evidence');
  assert.equal(updatedEvidence.reconciliations[0].fields[0].selectedPythonLogCandidateId, 'candidate-damage');
  assert.match(form.textContent, /Candidate selected/);
  assert.equal(save.disabled, true, 'a successful decision cannot be double-submitted');
});

test('admin reconciliation explains claim conflicts and permits a deliberate retry', async () => {
  const { target, document, evidence } = fixture();
  await renderAdminPythonLogCandidateReconciliation(evidence, {
    target, document, requestJson: async () => { throw new Error('candidate_conflicts_with_claim'); },
  });
  const form = target.find((node) => node.tagName === 'form');
  const save = target.find((node) => node.tagName === 'button');
  const reason = target.find((node) => node.tagName === 'textarea');
  reason.value = 'Synthetic conflict retry explanation.';
  await form.listeners.get('submit')({ preventDefault() {} });
  assert.match(form.textContent, /participant claim differs/);
  assert.equal(save.disabled, false);
});

test('admin reconciliation distinguishes a saved selection from a failed evidence refresh', async () => {
  const { target, document, evidence } = fixture();
  await renderAdminPythonLogCandidateReconciliation(evidence, {
    target, document,
    requestJson: async (_url, options) => {
      if (options?.method === 'POST') return { reused: false };
      throw new Error('temporary refresh failure');
    },
  });
  const form = target.find((node) => node.tagName === 'form');
  const checkbox = target.find((node) => node.tagName === 'input');
  const reason = target.find((node) => node.tagName === 'textarea');
  const save = target.find((node) => node.tagName === 'button');
  checkbox.checked = true;
  reason.value = 'Evidence comparison completed.';
  await form.listeners.get('submit')({ preventDefault() {} });
  assert.match(form.textContent, /Candidate selected/);
  assert.match(form.textContent, /selection was saved, but the evidence view could not refresh/);
  assert.equal(save.disabled, true, 'a saved reconciliation stays protected from a duplicate submission');
});
