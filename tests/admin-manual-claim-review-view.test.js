import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminManualClaimReview } from '../src/ui/admin-manual-claim-review-view.js';

class Element {
  constructor(tagName) { this.tagName = tagName; this.children = []; this.listeners = new Map(); this.attributes = new Map(); this.disabled = false; this.required = false; this.value = ''; }
  append(...nodes) { this.children.push(...nodes); }
  add(option) { this.children.push(option); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  set textContent(value) { this._textContent = String(value); this.children = []; }
  get textContent() { return [this._textContent || '', ...this.children.map((child) => child.textContent || '')].join(''); }
  find(predicate) { if (predicate(this)) return this; for (const child of this.children) { const found = child.find?.(predicate); if (found) return found; } return null; }
  findAll(predicate, result = []) { if (predicate(this)) result.push(this); for (const child of this.children) child.findAll?.(predicate, result); return result; }
}

function fixture(overrides = {}) {
  const target = new Element('div');
  const document = { createElement: (tag) => new Element(tag), createTextNode: (text) => ({ textContent: String(text) }) };
  const item = {
    claimId: 'claim-1', eventCode: 'EVT1', participantName: '<img src=x onerror=alert(1)>', metricCode: 'credits',
    value: 99809, unit: 'credits', evidenceState: 'submitted', sourceReviewAcknowledged: true, enteredAt: '2026-11-14T20:00:00Z',
    participantReason: '<script>claimed from result screen</script>',
    sourceCandidate: { status: 'mapped', value: 99809, unit: 'credits' }, sourceComparison: 'differs',
    screenshotRequired: true, acceptedScreenshot: false, requiredScreenshotKind: 'credits_xp',
    reviewState: 'pending_review', scoreEligible: true, canAcceptForScore: false,
    ...overrides,
  };
  return { target, document, items: [item], item };
}

test('admin claim review shows source and screenshot gates as safe text without selecting a value', () => {
  const { target, document, items } = fixture();
  renderAdminManualClaimReview(target, items, { document, requestJson: async () => { throw new Error('unexpected request'); } });
  const text = target.textContent;
  assert.ok(text.includes('<img src=x onerror=alert(1)>'), 'untrusted identity is displayed as text');
  assert.ok(text.includes('<script>claimed from result screen</script>'), 'untrusted participant reason is displayed as text');
  assert.ok(text.includes('python.log candidate: 99809 credits; participant claim differs'));
  const comparisonCard = target.find(node => node.className === 'claim-comparison');
  assert.equal(comparisonCard.getAttribute('data-state'), 'mismatch');
  assert.match(comparisonCard.textContent, /Participant claim.*python\.log candidate.*Mismatch/);
  assert.ok(text.includes('Logged Credits may include modifiers'));
  assert.ok(text.includes('A required Credits and XP screenshot must be accepted'));
  const form = target.find((node) => node.tagName === 'form');
  assert.ok(form);
  const comparison = form.find((node) => node.tagName === 'input');
  assert.equal(comparison.required, true);
  const select = form.find((node) => node.tagName === 'select');
  assert.equal(select.getAttribute('aria-label'), 'Claim decision');
  const scoreOption = select.children.find((option) => option.value === 'accepted_for_score');
  assert.equal(scoreOption.disabled, true, 'score acceptance is visibly blocked until required evidence is accepted');
  assert.ok(select.children.some((option) => option.value === 'accepted_supplemental'));
  assert.ok(select.children.some((option) => option.value === 'rejected'));
  assert.equal(target.findAll((node) => node.tagName === 'form').length, 1);
});

test('admin claim review posts the exact decision and reason then reloads the queue without scoring', async () => {
  const { target, document, items } = fixture({ acceptedScreenshot: true, canAcceptForScore: true });
  const calls = []; let refreshed = 0;
  renderAdminManualClaimReview(target, items, {
    document,
    requestJson: async (url, options) => { calls.push([url, options]); return { reviewState: 'accepted_supplemental' }; },
    onSaved: async () => { refreshed += 1; },
  });
  const form = target.find((node) => node.tagName === 'form');
  const comparison = form.find((node) => node.tagName === 'input');
  const select = form.find((node) => node.tagName === 'select');
  const reason = form.find((node) => node.tagName === 'textarea');
  const save = form.find((node) => node.tagName === 'button');
  comparison.checked = true; select.value = 'accepted_supplemental'; reason.value = 'Compared against the matching event evidence.';
  await form.listeners.get('submit')({ preventDefault() {} });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/participant-reward-claims/claim-1/review');
  assert.deepEqual(JSON.parse(calls[0][1].body), { decision: 'accepted_supplemental', reason: reason.value, sourceComparisonReviewed: true });
  assert.equal(refreshed, 1);
  assert.equal(save.disabled, true);
  assert.match(form.textContent, /Claim decision saved; this claim did not change the score/);
  assert.equal(calls.some(([url]) => /calculate|publish/i.test(url)), false, 'review does not calculate or publish');
});

test('reports a saved claim when refreshing the review queue fails', async () => {
  const { target, document, items } = fixture();
  renderAdminManualClaimReview(target, items, {
    document,
    requestJson: async () => ({ reviewState: 'rejected' }),
    onSaved: async () => { throw new Error('refresh failed'); },
  });
  const form = target.find((node) => node.tagName === 'form');
  form.find((node) => node.tagName === 'input').checked = true;
  form.find((node) => node.tagName === 'select').value = 'rejected';
  form.find((node) => node.tagName === 'textarea').value = 'Reviewed the evidence.';
  await form.listeners.get('submit')({ preventDefault() {} });
  assert.match(form.textContent, /Claim decision saved/);
  assert.match(form.textContent, /decision was saved, but the claim list could not refresh/);
  assert.equal(form.find((node) => node.tagName === 'button').disabled, true);
});

test('admin claim review explains screenshot and candidate blockers and permits a deliberate retry', async () => {
  const { target, document, items } = fixture({ acceptedScreenshot: true, canAcceptForScore: true });
  renderAdminManualClaimReview(target, items, { document, requestJson: async () => { throw new Error('required_screenshot_not_accepted'); } });
  const form = target.find((node) => node.tagName === 'form');
  const comparison = form.find((node) => node.tagName === 'input');
  const select = form.find((node) => node.tagName === 'select');
  const reason = form.find((node) => node.tagName === 'textarea');
  const save = form.find((node) => node.tagName === 'button');
  comparison.checked = true; select.value = 'accepted_for_score'; reason.value = 'Evidence comparison completed.';
  await form.listeners.get('submit')({ preventDefault() {} });
  assert.match(form.textContent, /Accept the matching required screenshot before accepting this claim/);
  assert.equal(save.disabled, false);
});

test('manual Base XP stays unmapped and uses the Team Score screenshot gate', () => {
  const { target, document, items } = fixture({
    metricCode: 'base_xp', value: 949, unit: 'xp',
    sourceCandidate: { status: 'not_mapped', value: null, unit: 'xp' }, sourceComparison: 'unavailable',
    requiredScreenshotKind: 'team_score', screenshotRequired: true, acceptedScreenshot: false,
    scoreEligible: true, canAcceptForScore: false,
  });
  renderAdminManualClaimReview(target, items, { document, requestJson: async () => { throw new Error('unexpected request'); } });
  assert.match(target.textContent, /no direct Base XP mapping/);
  assert.match(target.textContent, /Base XP must be checked against Team Score/);
  assert.match(target.textContent, /A required Team Score screenshot must be accepted before this claim can be accepted/);
  const select = target.find((node) => node.tagName === 'select');
  assert.equal(select.children.find((option) => option.value === 'accepted_for_score').disabled, true);
});

test('Ship XP and Detailed Report claims stay supplemental and explain their screenshot gate accurately', async () => {
  const { target, document, item } = fixture({
    metricCode: 'ship_xp', value: 9016, unit: 'ship_xp',
    sourceCandidate: { status: 'mapped', value: 9016, unit: 'ship_xp' }, sourceComparison: 'matches',
    requiredScreenshotKind: 'credits_xp', screenshotRequired: false, acceptedScreenshot: false,
    scoreEligible: false, canAcceptForScore: false,
  });
  const detailed = {
    ...item, claimId: 'detail-claim', metricCode: 'spotting_damage', value: 31567, unit: 'damage',
    sourceCandidate: { status: 'not_mapped', value: null, unit: 'damage' }, sourceComparison: 'unavailable',
    requiredScreenshotKind: 'detailed_report', screenshotRequired: true, acceptedScreenshot: false,
    scoreEligible: false, canAcceptForScore: false,
  };
  let requestCount = 0;
  renderAdminManualClaimReview(target, [item, detailed], {
    document,
    requestJson: async () => { requestCount += 1; throw new Error('required_screenshot_not_accepted'); },
  });
  assert.match(target.textContent, /Ship XP is not Base XP/);
  assert.match(target.textContent, /No accepted Credits and XP screenshot is required/);
  assert.match(target.textContent, /A required Detailed Report screenshot must be accepted before this claim can be accepted/);
  const forms = target.findAll((node) => node.tagName === 'form');
  assert.equal(forms.length, 2);
  for (const form of forms) {
    const select = form.find((node) => node.tagName === 'select');
    assert.equal(select.children.some((option) => option.value === 'accepted_for_score'), false);
    assert.ok(select.children.some((option) => option.value === 'accepted_supplemental'));
  }
  const detailForm = forms[1];
  const detailSelect = detailForm.find((node) => node.tagName === 'select');
  const detailReason = detailForm.find((node) => node.tagName === 'textarea');
  const detailSave = detailForm.find((node) => node.tagName === 'button');
  detailSelect.value = 'accepted_supplemental'; detailReason.value = 'Supporting detail reviewed.';
  await detailForm.listeners.get('submit')({ preventDefault() {} });
  assert.equal(requestCount, 1);
  assert.match(detailForm.textContent, /Accept the matching required screenshot before accepting this claim/);
  assert.equal(detailSave.disabled, false);
});

test('optional screenshots do not block otherwise eligible score claims', () => {
  const { target, document, items } = fixture({
    sourceCandidate: { status: 'unavailable', value: null, unit: 'damage' }, sourceComparison: 'unavailable',
    screenshotRequired: false, acceptedScreenshot: false, scoreEligible: true, canAcceptForScore: true,
  });
  renderAdminManualClaimReview(target, items, { document, requestJson: async () => { throw new Error('unexpected request'); } });
  assert.match(target.textContent, /No accepted Credits and XP screenshot is required by the current event policy/);
  const form = target.find((node) => node.tagName === 'form');
  const select = form.find((node) => node.tagName === 'select');
  assert.equal(select.children.find((option) => option.value === 'accepted_for_score').disabled, false);
  assert.equal(form.find((node) => node.tagName === 'input'), null);
});

test('non-zero Training Battle reward claims display the zero rule and disable acceptance choices', () => {
  const { target, document, item } = fixture({
    value: 71292, requiredScreenshotKind: 'credits_xp', screenshotRequired: false,
    trainingRewardMustBeZero: true, trainingRewardViolation: true, canAcceptForScore: true,
  });
  const shipXp = {
    ...item, claimId: 'claim-ship-xp', metricCode: 'ship_xp', value: 9016, unit: 'ship_xp', scoreEligible: false,
    trainingRewardMustBeZero: true, trainingRewardViolation: true,
  };
  renderAdminManualClaimReview(target, [item, shipXp], { document, requestJson: async () => { throw new Error('unexpected request'); } });
  assert.match(target.textContent, /Training Battle rule: Credits, Ship XP, and Free XP are zero/);
  assert.match(target.textContent, /This non-zero claim cannot be accepted/);
  const forms = target.findAll((node) => node.tagName === 'form');
  assert.equal(forms.length, 2);
  for (const form of forms) {
    const options = form.find((node) => node.tagName === 'select').children;
    const acceptanceOptions = options.filter((option) => ['accepted_for_score', 'accepted_supplemental'].includes(option.value));
    assert.ok(acceptanceOptions.length > 0);
    assert.ok(acceptanceOptions.every((option) => option.disabled));
    assert.equal(options.find((option) => option.value === 'rejected')?.disabled, false);
  }
});

test('admin claim review omits decision controls for prior decisions and caps rendered queue size', () => {
  const { target, document, items, item } = fixture({ reviewState: 'rejected', reviewReason: 'Evidence did not match.', reviewerIdentity: 'admin-1' });
  renderAdminManualClaimReview(target, [...items, ...Array.from({ length: 150 }, (_, index) => ({ ...item, claimId: `claim-${index + 2}` }))], {
    document, requestJson: async () => { throw new Error('unexpected request'); },
  });
  assert.equal(target.findAll((node) => node.tagName === 'section').length, 100);
  assert.equal(target.findAll((node) => node.tagName === 'form').length, 0);
  assert.ok(target.textContent.includes('rejected by admin-1'));
});

test('direct manual scoring offers source acknowledgement without an original log', () => {
  const {target,document,items} = fixture({directManual:true,canAcceptForScore:true,
    sourceCandidate:{status:'not_available',value:null,unit:'credits'}});
  renderAdminManualClaimReview(target,items,{document,requestJson:async()=>{}});
  assert.match(target.textContent,/matching battle evidence/);
  assert.ok(target.find(node=>node.tagName==='input'));
});
