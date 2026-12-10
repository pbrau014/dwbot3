import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminParticipantActionHistory } from '../src/ui/admin-participant-action-history-view.js';

function createElement(tagName) {
  return {
    tagName, children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    set textContent(value) { this._textContent = value; },
    get textContent() { return this._textContent; },
  };
}

test('renders only safe action labels and participant names as text nodes', () => {
  const target = createElement('ul');
  const result = renderAdminParticipantActionHistory(target, {
    items: [{
      participantDisplayName: '<img src=x onerror=alert(1)>',
      operationId: 'send-tournament-chat',
      status: 'completed',
      outcomeCode: 'posted',
      createdAt: '2026-11-09T16:00:00.000Z',
      messageText: 'must not render',
      discordMessageId: '22345678901234568',
    }],
    hasMore: false,
  }, createElement);
  assert.equal(result.displayedCount, 1);
  assert.ok(target.children[0].children[0].textContent.includes('<img src=x onerror=alert(1)>'));
  assert.match(target.children[0].children[1].textContent, /Post to tournament chat · Complete · Posted to Discord/);
  assert.doesNotMatch(target.children[0].children[1].textContent, /must not render|22345678901234568/);
  assert.equal(target.children[0].children[0].innerHTML, undefined);
});

test('caps participant action history rendering and rejects malformed payloads', () => {
  const target = createElement('ul');
  const result = renderAdminParticipantActionHistory(target, {
    items: Array.from({ length: 70 }, () => ({
      participantDisplayName: 'Synthetic player', operationId: 'send-tournament-chat',
      status: 'declined', outcomeCode: 'workspace_unavailable', createdAt: '2026-11-09T16:00:00.000Z',
    })),
    hasMore: true,
  }, createElement);
  assert.equal(result.displayedCount, 50);
  assert.equal(result.hasMore, true);
  assert.equal(target.children.length, 50);
  assert.throws(() => renderAdminParticipantActionHistory(target, {}, createElement), /response/i);
});
