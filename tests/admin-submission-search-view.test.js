import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminSubmissionSearch } from '../src/ui/admin-submission-search-view.js';

function createElement(tagName) {
  return {
    tagName, children: [], dataset: {},
    append(...nodes) { this.children.push(...nodes); },
    setAttribute(name, value) { this[name] = value; },
    replaceChildren(...nodes) { this.children = nodes; },
    set textContent(value) { this._textContent = value; },
    get textContent() { return this._textContent; },
  };
}

test('renders scoped submission matches using text nodes and offers evidence navigation', () => {
  const target = createElement('ul');
  const payload = {
    items: [{
      submissionId: 'submission-1', eventCode: 'SYN1', participantDisplayName: '<img src=x onerror=alert(1)>',
      status: 'review_required', crossParticipantDuplicateReview: true, receivedAt: '2026-11-08T12:00:00.000Z', discordUserId: 'private-id',
    }],
    hasMore: false,
    limit: 50,
  };
  const result = renderAdminSubmissionSearch(target, payload, createElement);
  assert.equal(result.displayedCount, 1);
  const nodes = target.children[0].children;
  assert.equal(nodes[0].tagName, 'strong');
  assert.equal(nodes[0].textContent, 'submission-1');
  assert.ok(nodes[1].textContent.includes('<img src=x onerror=alert(1)>'));
  assert.equal(nodes[2].tagName, 'button');
  assert.equal(nodes[2].dataset.evidenceId, 'submission-1');
  assert.equal(nodes[2].textContent, 'Open submission evidence');
  assert.equal(nodes[3].textContent, 'Needs review · replay shared across participants');
  assert.equal(nodes[3].role, 'status');
  assert.equal(Object.hasOwn(result, 'discordUserId'), false);
  assert.ok(nodes.every((node) => node.innerHTML === undefined));
});

test('caps the displayed match list and reports more results', () => {
  const target = createElement('ul');
  const payload = { items: Array.from({ length: 80 }, (_, index) => ({
    submissionId: 'submission-' + index, eventCode: 'SYN1', participantDisplayName: 'Pilot ' + index,
  })), hasMore: true, limit: 100 };
  const result = renderAdminSubmissionSearch(target, payload, createElement);
  assert.equal(result.displayedCount, 50);
  assert.equal(result.hasMore, true);
  assert.equal(target.children.length, 50);
  assert.throws(() => renderAdminSubmissionSearch(target, {}, createElement), /search result/i);
  assert.equal(renderAdminSubmissionSearch(target, { items: [] }, createElement).displayedCount, 0);
  assert.match(target.children[0].textContent, /No matching submissions.*selected tournament/);
});
