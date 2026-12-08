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

  function claim({ eventId, participantId, submissionId, requestSha256, createdAt }) {
    const key = [eventId, participantId, submissionId];
    if (reserve.run(...key, requestSha256, createdAt).changes === 1) return { state: 'claimed' };
    const existing = find.get(...key);
    if (existing.request_sha256 !== requestSha256) return { state: 'conflict' };
    if (!existing.receipt_json) return { state: 'pending', createdAt: existing.created_at };
    return { state: 'confirmed', receipt: JSON.parse(existing.receipt_json) };
  }

  function saveReceipt({ eventId, participantId, submissionId, requestSha256, receipt }) {
    if (confirm.run(JSON.stringify(receipt), eventId, participantId, submissionId, requestSha256).changes !== 1) {
      throw new Error('The upload receipt could not be recorded for the claimed submission.');
    }
  }

  return Object.freeze({ claim, saveReceipt });
}
