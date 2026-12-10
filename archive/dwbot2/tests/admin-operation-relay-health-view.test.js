import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminOperationRelayHealth } from '../src/ui/admin-operation-relay-health-view.js';

function createElement(tagName) {
  return {
    tagName, children: [],
    set textContent(value) { this._textContent = value; },
    get textContent() { return this._textContent; },
  };
}

test('renders bounded owner and relay health without untrusted error text', () => {
  const target = { replaceChildren(...nodes) { this.children = nodes; } };
  const count = renderAdminOperationRelayHealth(target, {
    status: 'available',
    relayStatus: 'available',
    ownerPollAt: '2026-11-09T16:00:00.000Z',
    ownerPollSucceeded: true,
    lastBatchClaimed: 2,
    lastBatchCompleted: 1,
    lastBatchDeferred: 1,
    relay: {
      waitingCount: 3, processingCount: 1, leaseExpiredCount: 0, retainedRequestCount: 4,
      expiredTotal: 2, rateLimitRejectsTotal: 5, queueFullRejectsTotal: 0, acceptedTotal: 8,
      lastRejectCode: 'rate_limited', lastRejectAt: 1794268800000,
      error: '<script>alert(1)</script>',
    },
  }, createElement);
  assert.equal(count, 17);
  const text = target.children.map((node) => node.textContent).join(' ');
  assert.match(text, /Owner poll connected/);
  assert.match(text, /Participant rate limit/);
  assert.doesNotMatch(text, /<script>|alert\(1\)/);
});

test('does not invent remote relay counters when the relay is not configured', () => {
  const target = { replaceChildren(...nodes) { this.children = nodes; } };
  renderAdminOperationRelayHealth(target, {
    status: 'not_configured', relayStatus: 'not_configured', ownerPollAt: null, ownerPollSucceeded: null,
    lastBatchClaimed: 0, lastBatchCompleted: 0, lastBatchDeferred: 0, relay: null,
  }, createElement);
  const text = target.children.map((node) => node.textContent).join(' ');
  assert.match(text, /Not configured/);
  assert.match(text, /No successful poll recorded/);
  assert.doesNotMatch(text, /requests waiting/);
});
