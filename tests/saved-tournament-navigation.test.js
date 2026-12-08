import test from 'node:test';
import assert from 'node:assert/strict';
import { includeSelectedSavedTournament, openSavedTournament, savedTournamentOpenMessage } from '../src/ui/saved-tournament-navigation.js';

const eventId = 'synthetic-event-older';

test('does not switch the Admin view when saved event loading fails', async () => {
  let committed = false;
  await assert.rejects(openSavedTournament({
    eventId,
    loadEvents: async () => { throw new Error('request_timed_out'); },
    commit: () => { committed = true; },
  }), /request_timed_out/);
  assert.equal(committed, false);
  assert.match(savedTournamentOpenMessage(new Error('request_timed_out')), /saved setup was not changed/i);
});

test('does not switch the Admin view when a stale saved tournament is no longer accessible', async () => {
  let committed = false;
  await assert.rejects(openSavedTournament({
    eventId,
    loadEvents: async () => [{ eventId: 'another-event' }],
    commit: () => { committed = true; },
  }), /saved_tournament_unavailable/);
  assert.equal(committed, false);
  assert.match(savedTournamentOpenMessage(new Error('saved_tournament_unavailable')), /reload the saved tournament list/i);
});

test('switches the Admin view only after the selected saved tournament is confirmed', async () => {
  const order = [];
  await openSavedTournament({
    eventId,
    loadEvents: async (requestedId) => {
      order.push(`loaded:${requestedId}`);
      return [{ eventId: 'older-event' }, { eventId }];
    },
    commit: () => { order.push('committed'); },
  });
  assert.deepEqual(order, [`loaded:${eventId}`, 'committed']);
});

test('an older saved tournament outside the newest 100 can be verified and opened', async () => {
  const newest = Array.from({ length: 100 }, (_, index) => ({ eventId: `newer-${index}` }));
  const older = { eventId, eventCode: 'OLDER', name: 'Older tournament' };
  const loaded = [];
  const events = await includeSelectedSavedTournament(newest, eventId, async (requestedId) => {
    loaded.push(requestedId);
    return older;
  });
  assert.deepEqual(loaded, [eventId]);
  assert.equal(events.length, 101);
  assert.equal(events[100], older);
  let committed = false;
  await openSavedTournament({ eventId, loadEvents: async () => events, commit: () => { committed = true; } });
  assert.equal(committed, true);
});

test('older saved tournament fallback rejects a mismatched event and preserves the prior list', async () => {
  const newest = Array.from({ length: 100 }, (_, index) => ({ eventId: `newer-${index}` }));
  await assert.rejects(includeSelectedSavedTournament(newest, eventId, async () => ({ eventId: 'another-event' })),
    /saved_tournament_unavailable/);
  assert.equal(newest.length, 100);
});
