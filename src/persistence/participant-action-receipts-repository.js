const ID = /^[A-Za-z0-9_-]{1,100}$/;
const ACTION_ID = /^act_[A-Fa-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const SNOWFLAKE = /^\d{17,24}$/;
const OPERATIONS = new Set(['send-tournament-chat', 'submit-support-request', 'correct-own-submission-field', 'submit-manual-reward-values']);
const OUTCOMES = new Set(['posted', 'corrected', 'values_recorded', 'event_inactive', 'participant_inactive', 'workspace_unavailable', 'not_authorized', 'invalid_request']);
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_LIMIT = 100;

function required(value, pattern, message) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(message);
  return value;
}
function timestamp(value) {
  if (typeof value !== 'string' || !UTC.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error('Participant action receipt time must be normalized UTC.');
  }
  return value;
}
function map(row) {
  return row ? Object.freeze({ actionId: row.action_id, eventId: row.event_id, participantId: row.participant_id,
    operationId: row.operation_id, idempotencyKey: row.idempotency_key, requestHash: row.request_hash,
    status: row.status, outcomeCode: row.outcome_code, discordMessageId: row.discord_message_id, createdAt: row.created_at }) : null;
}

export function createParticipantActionReceiptsRepository({ db } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') throw new Error('An open DWBOT action receipt database is required.');
  const byAction = db.prepare('SELECT * FROM participant_action_receipts WHERE action_id = ?');
  const byIdempotency = db.prepare('SELECT * FROM participant_action_receipts WHERE event_id = ? AND participant_id = ? AND operation_id = ? AND idempotency_key = ?');
  const latestForEvent = db.prepare(
    "SELECT r.event_id,r.participant_id,CASE WHEN p.deletion_state = 'active' THEN p.display_name ELSE 'Former participant' END AS participant_display_name," +
    'r.operation_id,r.status,r.outcome_code,r.created_at FROM participant_action_receipts r ' +
    'JOIN participants p ON p.participant_id = r.participant_id WHERE r.event_id = ? ' +
    'ORDER BY r.created_at DESC,r.action_id DESC LIMIT ?',
  );
  const insert = db.prepare(`INSERT INTO participant_action_receipts
    (action_id,event_id,participant_id,operation_id,idempotency_key,request_hash,status,outcome_code,discord_message_id,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);

  function findByActionId({ actionId } = {}) { return map(byAction.get(required(actionId, ACTION_ID, 'Participant action ID is invalid.'))); }
  function findByIdempotencyKey({ eventId, participantId, operationId = 'send-tournament-chat', idempotencyKey } = {}) {
    return map(byIdempotency.get(required(eventId, ID, 'Event ID is invalid.'), required(participantId, ID, 'Participant ID is invalid.'),
      OPERATIONS.has(operationId) ? operationId : '', required(idempotencyKey, /^[A-Za-z0-9_-]{16,100}$/, 'Participant action idempotency key is invalid.')));
  }

  function listLatestForEvent({ eventId, limit = 50 } = {}) {
    const validEventId = required(eventId, ID, 'Event ID is invalid.');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new Error('Participant action history limit is invalid.');
    const rows = latestForEvent.all(validEventId, limit + 1);
    const items = rows.slice(0, limit).map((row) => Object.freeze({
      eventId: row.event_id,
      participantId: row.participant_id,
      participantDisplayName: row.participant_display_name,
      operationId: row.operation_id,
      status: row.status,
      outcomeCode: row.outcome_code,
      createdAt: row.created_at,
    }));
    return Object.freeze({ items: Object.freeze(items), hasMore: rows.length > limit });
  }

  function record(input = {}) {
    const values = {
      actionId: required(input.actionId, ACTION_ID, 'Participant action ID is invalid.'),
      eventId: required(input.eventId, ID, 'Event ID is invalid.'),
      participantId: required(input.participantId, ID, 'Participant ID is invalid.'),
      operationId: OPERATIONS.has(input.operationId) ? input.operationId : '',
      idempotencyKey: required(input.idempotencyKey, /^[A-Za-z0-9_-]{16,100}$/, 'Participant action idempotency key is invalid.'),
      requestHash: required(input.requestHash, HASH, 'Participant action request hash is invalid.'),
      status: input.status,
      outcomeCode: input.outcomeCode,
      discordMessageId: input.discordMessageId ?? null,
      createdAt: timestamp(input.createdAt),
    };
    if (!values.operationId || !['completed', 'declined'].includes(values.status) || !OUTCOMES.has(values.outcomeCode) ||
        (values.status === 'completed' && !(
          (values.outcomeCode === 'posted' && SNOWFLAKE.test(values.discordMessageId || '')) ||
          (values.outcomeCode === 'corrected' && values.operationId === 'correct-own-submission-field' && values.discordMessageId === null) ||
          (values.outcomeCode === 'values_recorded' && values.operationId === 'submit-manual-reward-values' && values.discordMessageId === null)
        )) ||
        (values.status === 'declined' && (['posted', 'corrected', 'values_recorded'].includes(values.outcomeCode) || values.discordMessageId !== null))) {
      throw new Error('Participant action receipt is invalid.');
    }
    const nested = db.isTransaction;
    db.exec(nested ? 'SAVEPOINT participant_receipt' : 'BEGIN IMMEDIATE');
    const finish = () => db.exec(nested ? 'RELEASE participant_receipt' : 'COMMIT');
    try {
      const existing = byAction.get(values.actionId) || byIdempotency.get(values.eventId, values.participantId, values.operationId, values.idempotencyKey);
      if (existing) {
        if (existing.request_hash !== values.requestHash || existing.event_id !== values.eventId || existing.participant_id !== values.participantId ||
            existing.operation_id !== values.operationId || existing.idempotency_key !== values.idempotencyKey || existing.status !== values.status ||
            existing.outcome_code !== values.outcomeCode || existing.discord_message_id !== values.discordMessageId) {
          throw new Error('Participant action idempotency conflict.');
        }
        finish();
        return map(existing);
      }
      insert.run(values.actionId, values.eventId, values.participantId, values.operationId, values.idempotencyKey, values.requestHash,
        values.status, values.outcomeCode, values.discordMessageId, values.createdAt);
      const saved = byAction.get(values.actionId);
      finish();
      return map(saved);
    } catch (error) { db.exec(nested ? 'ROLLBACK TO participant_receipt; RELEASE participant_receipt' : 'ROLLBACK'); throw error; }
  }
  return Object.freeze({ findByActionId, findByIdempotencyKey, listLatestForEvent, record });
}
