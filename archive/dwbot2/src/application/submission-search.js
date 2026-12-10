const MAX_QUERY_LENGTH = 100;
const MAX_LIMIT = 100;
const EVENT_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function createSubmissionSearchService({ searchRepository, authorizeSearch } = {}) {
  if (typeof searchRepository?.findSubmissions !== 'function') {
    throw new Error('A submission-search persistence repository is required.');
  }
  if (typeof authorizeSearch !== 'function') {
    throw new Error('A trusted submission-search authorization callback is required.');
  }

  async function searchSubmissions({ eventId, query = '', limit = 50 } = {}, actor) {
    if (typeof eventId !== 'string' || !EVENT_ID.test(eventId.trim())) {
      throw new Error('A valid event ID is required for submission search.');
    }
    const validEventId = eventId.trim();
    if (typeof query !== 'string' || query.trim().length > MAX_QUERY_LENGTH) {
      throw new Error('Search text must be no more than ' + MAX_QUERY_LENGTH + ' characters.');
    }
    const searchTerm = query.trim();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new Error('Search limit must be between 1 and ' + MAX_LIMIT + '.');
    }
    if (!actor || typeof actor !== 'object' || Array.isArray(actor)) {
      throw new Error('An authenticated submission-search actor is required.');
    }
    const scope = Object.freeze({ eventId: validEventId, query: searchTerm, operation: 'search-submissions' });
    if (await authorizeSearch(Object.freeze({ ...actor }), scope) !== true) {
      throw new Error('Actor is not authorized to search submissions for this event.');
    }

    const page = searchRepository.findSubmissions({ eventId: validEventId, query: searchTerm, limit });
    return Object.freeze({ items: page.items, limit, hasMore: page.hasMore });
  }

  return Object.freeze({ searchSubmissions });
}
