import test from 'node:test';
import assert from 'node:assert/strict';
import { isBetaEventAvailable } from '../src/ui/admin-event-availability.js';

test('makes one-night and four-night beta events available to organizer controls', () => {
  assert.equal(isBetaEventAvailable('pilot'), true);
  assert.equal(isBetaEventAvailable('four_night_beta'), true);
});

test('keeps event formats outside the active beta unavailable to organizer controls', () => {
  assert.equal(isBetaEventAvailable('mock_pilot'), false);
  assert.equal(isBetaEventAvailable('grand_yolo'), false);
  assert.equal(isBetaEventAvailable('unknown'), false);
});
