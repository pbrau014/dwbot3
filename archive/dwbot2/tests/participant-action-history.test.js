import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantActionHistoryService } from '../src/application/participant-action-history.js';

test('participant action history is bounded, event-scoped, and administrator-only', async () => {
  let requested;
  const service = createParticipantActionHistoryService({
    receiptRepository: { listLatestForEvent: (input) => {
      requested = input;
      return { items: [], hasMore: false };
    } },
    eventsRepository: { getEventDetails: ({ eventId }) => eventId === 'event-1' ? { event: { eventId } } : null },
    authorizeRead: (actor, scope) => actor.role === 'administrator' && scope.operation === 'read-participant-action-receipts',
  });
  const result = await service.listForEvent({ eventId: 'event-1', limit: 25 }, { identity: 'host', role: 'administrator' });
  assert.deepEqual(requested, { eventId: 'event-1', limit: 25 });
  assert.deepEqual(result, { items: [], limit: 25, hasMore: false });
  await assert.rejects(
    () => service.listForEvent({ eventId: 'event-1' }, { identity: 'player', role: 'participant' }),
    /not authorized/i,
  );
  await assert.rejects(
    () => service.listForEvent({ eventId: 'missing-event' }, { identity: 'host', role: 'administrator' }),
    /not found/i,
  );
  await assert.rejects(
    () => service.listForEvent({ eventId: 'event-1', limit: 101 }, { identity: 'host', role: 'administrator' }),
    /limit/i,
  );
});
