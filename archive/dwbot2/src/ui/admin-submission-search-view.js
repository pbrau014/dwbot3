const DISPLAY_LIMIT = 50;
const SUBMISSION_ID = /^[A-Za-z0-9_-]{1,100}$/;

export function renderAdminSubmissionSearch(target, payload, createElement, { showQuarantine = false } = {}) {
  const makeElement = createElement || target?.ownerDocument?.createElement?.bind(target.ownerDocument);
  if (!target || typeof target.replaceChildren !== 'function' || typeof makeElement !== 'function') {
    throw new TypeError('An admin submission-search list is required.');
  }
  if (!payload || !Array.isArray(payload.items)) throw new Error('Unsupported submission-search result.');
  const allItems = payload.items;
  const items = allItems.slice(0, DISPLAY_LIMIT);
  target.replaceChildren();
  if (items.length === 0) {
    const empty = makeElement('li');
    empty.className = 'help empty-state';
    empty.textContent = 'No matching submissions. Check the selected tournament or try another participant name or submission ID.';
    target.append(empty);
    return Object.freeze({ displayedCount: 0, hasMore: Boolean(payload.hasMore) });
  }

  for (const item of items) {
    const row = makeElement('li');
    const title = makeElement('strong');
    title.textContent = typeof item?.submissionId === 'string' ? item.submissionId : 'Submission ID unavailable';
    const details = makeElement('small');
    details.textContent = [
      item?.eventCode,
      item?.participantDisplayName,
      item?.status,
      item?.receivedAt,
    ].filter((value) => typeof value === 'string' && value.length > 0).join(' - ');
    row.append(title, details);
    if (typeof item?.submissionId === 'string' && SUBMISSION_ID.test(item.submissionId)) {
      const button = makeElement('button');
      button.type = 'button';
      button.className = 'button secondary';
      button.textContent = 'Open submission evidence';
      button.dataset.evidenceId = item.submissionId;
      button.setAttribute('aria-label', 'Open evidence for submission ' + item.submissionId);
      row.append(button);
      if (showQuarantine) {
        const review = makeElement('button');
        review.type = 'button';
        review.className = 'button secondary';
        review.dataset.reviewQuarantineFor = item.submissionId;
        review.textContent = 'Review quarantine';
        review.setAttribute('aria-label', 'Review quarantine for submission ' + item.submissionId);
        row.append(review);
      }
    }
    if (item?.crossParticipantDuplicateReview === true) {
      const badge = makeElement('span');
      badge.className = 'badge';
      badge.setAttribute('role', 'status');
      badge.textContent = 'Needs review · replay shared across participants';
      row.append(badge);
    }
    target.append(row);
  }
  return Object.freeze({
    displayedCount: items.length,
    hasMore: Boolean(payload.hasMore) || allItems.length > DISPLAY_LIMIT,
  });
}
