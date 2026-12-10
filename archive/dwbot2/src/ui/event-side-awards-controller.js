import { renderEventSideAwards } from './admin-game-view.js';

function text(values, name) { return String(values.get(name) ?? '').trim(); }
function nullable(value) { return value || null; }

export function buildSideAwardDefinition(values) {
  const awardScope = text(values, 'awardScope');
  const awardType = text(values, 'awardType');
  const publicDisplayApproved = values.get('publicDisplayApproved') === 'on' || values.get('publicDisplayApproved') === true;
  const paid = ['cash', 'game_currency'].includes(awardType);
  return Object.freeze({
    awardScope,
    tournamentPhase: nullable(text(values, 'tournamentPhase')),
    scoringNightKey: awardScope === 'event_night' ? nullable(text(values, 'scoringNightKey')) : null,
    gameId: awardScope === 'game_match_round' ? nullable(text(values, 'gameId')) : null,
    awardName: text(values, 'awardName'),
    eligibility: text(values, 'eligibility'),
    achievementCondition: text(values, 'achievementCondition'),
    awardType,
    amount: paid && text(values, 'amount') !== '' ? Number(text(values, 'amount')) : null,
    amountUnit: paid ? nullable(text(values, 'amountUnit')) : null,
    itemDescription: awardType === 'item' ? nullable(text(values, 'itemDescription')) : null,
    tieHandling: text(values, 'tieHandling'),
    fulfillmentOwner: text(values, 'fulfillmentOwner'),
    fulfillmentMethod: text(values, 'fulfillmentMethod'),
    deliveryTiming: text(values, 'deliveryTiming'),
    publicDisplayApproved,
    publicDescription: publicDisplayApproved ? nullable(text(values, 'publicDescription')) : null,
  });
}

export function bindEventSideAwards({ root, requestJson, getFormValues = form => new FormData(form), render = renderEventSideAwards } = {}) {
  if (!root?.addEventListener || typeof requestJson !== 'function' || typeof getFormValues !== 'function' || typeof render !== 'function') {
    throw new Error('Side-award UI dependencies are required.');
  }
  const update = async (eventId, target) => {
    const payload = await requestJson('/api/events/' + encodeURIComponent(eventId) + '/side-awards');
    render(target, payload, eventId);
  };

  root.addEventListener('click', async event => {
    const button = event.target.closest?.('button[data-load-event-side-awards]');
    if (!button) return;
    button.disabled = true;
    const target = button.parentElement?.querySelector('[data-event-side-awards-for]');
    try {
      await update(button.dataset.loadEventSideAwards, target);
    } catch {
      const status = target?.ownerDocument?.createElement('p');
      if (status) {
        status.setAttribute('role', 'status');
        status.textContent = 'Side awards could not be loaded. Confirm the event configuration and administrator access, then retry.';
        target.replaceChildren(status);
      }
    } finally {
      button.disabled = false;
    }
  });

  root.addEventListener('submit', async event => {
    const definitionForm = event.target.closest?.('form[data-side-award-definition]');
    const fulfillmentForm = event.target.closest?.('form[data-side-award-fulfillment]');
    const form = definitionForm || fulfillmentForm;
    if (!form) return;
    event.preventDefault();
    const values = getFormValues(form);
    const status = form.querySelector('[role="status"]');
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    if (status) status.textContent = 'Saving a new audited version…';
    const eventId = form.dataset.sideAwardEvent;
    const target = form.closest?.('section[data-event-side-awards-for]') || null;
    let saved = false;
    try {
      let url;
      let body;
      if (definitionForm) {
        url = '/api/events/' + encodeURIComponent(eventId) + '/side-awards';
        body = {
          awardId: nullable(form.dataset.awardId),
          expectedVersion: Number(form.dataset.expectedVersion),
          definition: buildSideAwardDefinition(values),
          reason: text(values, 'reason'),
        };
      } else {
        url = '/api/events/' + encodeURIComponent(eventId) + '/side-awards/' + encodeURIComponent(form.dataset.awardId) + '/fulfillment';
        body = {
          definitionVersion: Number(form.dataset.definitionVersion),
          expectedVersion: Number(form.dataset.expectedVersion),
          state: text(values, 'state'),
          recipientParticipantId: nullable(text(values, 'recipientParticipantId')),
          privateNote: nullable(text(values, 'privateNote')),
          publicStatusApproved: values.get('publicStatusApproved') === 'on' || values.get('publicStatusApproved') === true,
          reason: text(values, 'reason'),
        };
      }
      await requestJson(url, { method: 'POST', body: JSON.stringify(body) });
      saved = true;
      if (status) status.textContent = definitionForm ? 'Side-award definition saved as a new version.' : 'Side-award fulfillment saved as a new version.';
    } catch {
      if (status) status.textContent = definitionForm
        ? 'Side-award definition was not saved. Check required scope details, load the latest version, and provide a reason.'
        : 'Fulfillment was not saved. Check the recipient, current award version, public approval, and reason.';
    }
    if (saved) {
      try {
        await update(eventId, target);
        if (target) {
          const notice = target.ownerDocument.createElement('p');
          notice.setAttribute('role', 'status');
          notice.textContent = definitionForm ? 'Side-award definition saved as a new version.' : 'Side-award fulfillment saved as a new version.';
          target.append(notice);
        }
      } catch {
        if (status) status.textContent = (definitionForm ? 'Side-award definition' : 'Fulfillment') +
          ' was saved, but the latest list could not be loaded. Reload the side-award list before making another change.';
        if (submit) submit.disabled = true;
      }
    }
    if (submit && !saved) submit.disabled = false;
  });
}
