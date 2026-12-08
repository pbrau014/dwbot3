const EVENT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_LIMIT = 100;

export function createParticipantActionHistoryService({ receiptRepository, eventsRepository, authorizeRead } = {}) {
  if (typeof receiptRepository?.listLatestForEvent !== 'function' || typeof eventsRepository?.getEventDetails !== 'function') {
    throw new Error('Participant action history repositories are required.');
  }
  if (typeof authorizeRead !== 'function') throw new Error('A trusted participant action history authorization callback is required.');

  async function listForEvent({ eventId, limit = 50 } = {}, actor) {
    if (typeof eventId !== 'string' || !EVENT_ID.test(eventId.trim())) throw new Error('A valid event ID is required.');
    const validEventId = eventId.trim();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new Error('History limit must be between 1 and ' + MAX_LIMIT + '.');
    if (!actor || typeof actor !== 'object' || Array.isArray(actor)) throw new Error('An authenticated administrator is required.');
    const scope = Object.freeze({ eventId: validEventId, operation: 'read-participant-action-receipts' });
    if (actor.role !== 'administrator' || await authorizeRead(Object.freeze({ ...actor }), scope) !== true) {
      throw new Error('Actor is not authorized to read participant action history for this event.');
    }
    if (!eventsRepository.getEventDetails({ eventId: validEventId })) throw new Error('Event was not found.');
    const page = receiptRepository.listLatestForEvent({ eventId: validEventId, limit });
    return Object.freeze({ items: page.items, limit, hasMore: page.hasMore });
  }

  return Object.freeze({ listForEvent });
}
