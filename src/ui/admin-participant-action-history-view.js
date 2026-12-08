const MAX_DISPLAYED_ITEMS = 50;

const OPERATION_LABELS = Object.freeze({
  'send-tournament-chat': 'Post to tournament chat',
  'submit-support-request': 'Send private support request',
  'correct-own-submission-field': 'Correct own result field',
});

const OUTCOME_LABELS = Object.freeze({
  posted: 'Posted to Discord',
  corrected: 'Correction recorded',
  event_inactive: 'Not completed · event is inactive',
  participant_inactive: 'Not completed · participant is not active in the event',
  workspace_unavailable: 'Not completed · destination is unavailable',
  not_authorized: 'Not completed · request was not authorized',
  invalid_request: 'Not completed · request was invalid',
});

function safeText(value, maxLength = 120) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, maxLength) : 'Unavailable';
}

function formatTimestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return 'Time unavailable';
  return new Date(value).toLocaleString();
}

export function renderAdminParticipantActionHistory(target, payload, createElement = (tag) => document.createElement(tag)) {
  if (!target || typeof target.replaceChildren !== 'function' || typeof createElement !== 'function' ||
      !payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.items)) {
    throw new Error('A participant action history response is required.');
  }
  const items = payload.items.slice(0, MAX_DISPLAYED_ITEMS);
  const nodes = items.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        typeof item.operationId !== 'string' || typeof item.status !== 'string' || typeof item.outcomeCode !== 'string') {
      throw new Error('Participant action history item is invalid.');
    }
    const row = createElement('li');
    const heading = createElement('strong');
    heading.textContent = safeText(item.participantDisplayName);
    const detail = createElement('small');
    const operation = OPERATION_LABELS[item.operationId] || 'DWBOT operation';
    const outcome = OUTCOME_LABELS[item.outcomeCode] || 'Outcome unavailable';
    const status = item.status === 'completed' ? 'Complete' : item.status === 'declined' ? 'Declined' : 'Status unavailable';
    detail.textContent = operation + ' · ' + status + ' · ' + outcome + ' · ' + formatTimestamp(item.createdAt);
    row.append(heading, detail);
    return row;
  });
  target.replaceChildren(...nodes);
  return Object.freeze({ displayedCount: nodes.length, hasMore: payload.hasMore === true });
}
