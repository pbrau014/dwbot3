const MAX_QUERY_LENGTH = 100;
const MAX_LIMIT = 100;
const EVENT_ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * @typedef {{ eventId: string, query: string, limit: number }} SubmissionSearchQuery
 * @typedef {{
 *   submissionId: string,
 *   eventId: string,
 *   eventCode: string,
 *   participantId: string,
 *   participantDisplayName: string,
 *   status: string,
 *   crossParticipantDuplicateReview: boolean,
 *   receivedAt: string
 * }} SubmissionSearchItem
 * @typedef {{ items: ReadonlyArray<SubmissionSearchItem>, hasMore: boolean }} SubmissionSearchPage
 */

/**
 * Creates the persistence boundary for bounded, event-scoped administrator searches.
 * The returned projection intentionally excludes Discord IDs, artifact storage keys,
 * OCR text, and other record contents.
 *
 * @param {{ db: { prepare: Function } }} opened
 * @returns {{ findSubmissions: (query: SubmissionSearchQuery) => SubmissionSearchPage }}
 */
export function createSubmissionSearchRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }

  const searchStatement = opened.db.prepare(
    'SELECT s.submission_id, s.event_id, e.event_code, s.participant_id, ' +
    "CASE WHEN p.deletion_state = 'active' THEN p.display_name ELSE 'Former participant' END AS participant_display_name, " +
    "s.status, CASE WHEN json_extract(s.event_metadata_json, '$.cross_participant_duplicate_review.status') = 'needs_review' THEN 1 ELSE 0 END AS duplicate_review, s.received_at " +
    'FROM submissions s JOIN events e ON e.event_id = s.event_id ' +
    'JOIN participants p ON p.participant_id = s.participant_id ' +
    'WHERE s.event_id = ? AND (length(?) = 0 OR instr(lower(s.submission_id), lower(?)) > 0 OR instr(lower(p.display_name), lower(?)) > 0) ' +
    'ORDER BY s.received_at DESC, s.submission_id DESC LIMIT ?',
  );

  /**
   * @param {SubmissionSearchQuery} query
   * @returns {SubmissionSearchPage}
   */
  function findSubmissions({ eventId, query, limit } = {}) {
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

    const rows = searchStatement.all(validEventId, searchTerm, searchTerm, searchTerm, limit + 1);
    const items = rows.slice(0, limit).map((row) => Object.freeze({
      submissionId: row.submission_id,
      eventId: row.event_id,
      eventCode: row.event_code,
      participantId: row.participant_id,
      participantDisplayName: row.participant_display_name,
      status: row.status,
      crossParticipantDuplicateReview: row.duplicate_review === 1,
      receivedAt: row.received_at,
    }));
    return Object.freeze({ items: Object.freeze(items), hasMore: rows.length > limit });
  }

  return Object.freeze({ findSubmissions });
}
