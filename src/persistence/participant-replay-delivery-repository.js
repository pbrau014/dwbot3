export function createParticipantReplayDeliveryRepository(db) {
  const reserve = db.prepare(`
    INSERT INTO participant_replay_delivery (event_id, participant_id, submission_id, request_sha256, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (event_id, participant_id, submission_id) DO NOTHING
  `);
  const find = db.prepare(`
    SELECT request_sha256, receipt_json, created_at FROM participant_replay_delivery
    WHERE event_id = ? AND participant_id = ? AND submission_id = ?
  `);
  const confirm = db.prepare(`
    UPDATE participant_replay_delivery SET receipt_json = ?
    WHERE event_id = ? AND participant_id = ? AND submission_id = ?
      AND request_sha256 = ? AND receipt_json IS NULL
  `);

  // A lookup never reserves a submission or calls a downstream relay.
  // The caller must have authenticated the current participant and event.
  function lookup({ eventId, participantId, submissionId, requestSha256 }) {
    const existing = find.get(eventId, participantId, submissionId);
    if (!existing) return { state: 'missing' };
    if (existing.request_sha256 !== requestSha256) return { state: 'conflict' };
    if (!existing.receipt_json) return { state: 'pending', createdAt: existing.created_at };
    const receipt = JSON.parse(existing.receipt_json);
    if (receipt?.status === 'score_rejected') {
      if (receipt.error !== 'score_occurrence_rejected' || receipt.submissionId !== submissionId || typeof receipt.gameId !== 'string') throw new Error('Invalid stored score rejection.');
      return { state: 'rejected', receipt };
    }
    return { state: 'confirmed', receipt };
  }

  function claim(input) {
    const {eventId, participantId, submissionId, requestSha256, createdAt} = input;
    if (reserve.run(eventId, participantId, submissionId, requestSha256, createdAt).changes === 1) return { state: 'claimed' };
    const existing = lookup(input);
    if (existing.state === 'missing') throw new Error('The claimed submission is missing.');
    return existing;
  }

  function saveReceipt({ eventId, participantId, submissionId, requestSha256, receipt }) {
    const serialized = JSON.stringify(receipt);
    if (confirm.run(serialized, eventId, participantId, submissionId, requestSha256).changes === 1) return;
    // Another connection may have reconciled the exact outcome while the
    // original writer awaited the destination. Never replace its receipt.
    const saved = find.get(eventId, participantId, submissionId);
    if (saved && saved.request_sha256 === requestSha256 && saved.receipt_json === serialized) return;
    throw new Error('The upload receipt could not be recorded for the claimed submission.');
  }

  // A recovery lookup must not claim a new ID or return the original payload.
  function readStatus({eventId,participantId,submissionId}) {
    const row = find.get(eventId,participantId,submissionId);
    if (!row) return null;
    if (!row.receipt_json) return {status:'pending'};
    const receipt = JSON.parse(row.receipt_json);
    if (receipt?.submissionId !== submissionId) return null;
    if (receipt.status === 'score_rejected') return {status:'score_rejected'};
    if (!['score_received','replay_received'].includes(receipt.status) ||
        typeof receipt.recordId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(receipt.recordId)) return null;
    return {status:receipt.status,recordId:receipt.recordId};
  }

  return Object.freeze({ claim, lookup, saveReceipt, readStatus });
}
