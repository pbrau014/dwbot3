const IDENTIFIER = /^[A-Za-z0-9_-]{1,100}$/;
const OUTCOMES = new Set(['received', 'processing', 'succeeded', 'failed', 'rejected']);
const TERMINAL = new Set(['succeeded', 'failed', 'rejected']);
const TRANSITIONS = Object.freeze({
  received: new Set(['processing', ...TERMINAL]),
  processing: new Set(TERMINAL),
});

function validIdentifier(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) throw new Error(label + ' is invalid.');
  return value;
}

function validText(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(label + ' is invalid.');
  }
  return value.trim();
}

function validUtc(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(label + ' must be normalized UTC.');
  return value;
}

export function createDiscordInteractionsRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function' || typeof opened.db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const db = opened.db;
  const insertInteraction = db.prepare(
    "INSERT INTO discord_interactions (interaction_id, user_id, event_id, command_or_action, outcome, received_at, completed_at) VALUES (?, ?, ?, ?, 'received', ?, NULL) ON CONFLICT(interaction_id) DO NOTHING",
  );
  const interactionById = db.prepare(
    'SELECT interaction_id, user_id, event_id, command_or_action, outcome, received_at, completed_at FROM discord_interactions WHERE interaction_id = ?',
  );
  const updateOutcome = db.prepare(
    'UPDATE discord_interactions SET outcome = ?, completed_at = ? WHERE interaction_id = ? AND outcome = ?',
  );

  function beginInteraction({ interactionId, userId = null, eventId = null, commandOrAction, receivedAt } = {}) {
    const id = validIdentifier(interactionId, 'Discord interaction ID');
    const user = validIdentifier(userId, 'Discord user ID', true);
    const event = validIdentifier(eventId, 'Event ID', true);
    const action = validText(commandOrAction, 'Discord command or action', 120);
    const timestamp = validUtc(receivedAt, 'Discord interaction receipt time');
    db.exec('BEGIN IMMEDIATE');
    try {
      const inserted = insertInteraction.run(id, user, event, action, timestamp).changes === 1;
      const row = interactionById.get(id);
      if (!row || row.user_id !== user || row.event_id !== event || row.command_or_action !== action) {
        throw new Error('Discord interaction ID already exists with different event details.');
      }
      db.exec('COMMIT');
      return Object.freeze({
        duplicate: !inserted,
        interactionId: row.interaction_id,
        userId: row.user_id,
        eventId: row.event_id,
        commandOrAction: row.command_or_action,
        outcome: row.outcome,
        receivedAt: row.received_at,
        completedAt: row.completed_at,
      });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function transitionOutcome({ interactionId, nextOutcome, completedAt = null } = {}) {
    const id = validIdentifier(interactionId, 'Discord interaction ID');
    if (!OUTCOMES.has(nextOutcome)) throw new Error('Discord interaction outcome is invalid.');
    const completed = TERMINAL.has(nextOutcome) ? validUtc(completedAt, 'Discord interaction completion time') : null;
    if (!TERMINAL.has(nextOutcome) && completedAt !== null) throw new Error('Non-terminal Discord interactions cannot have a completion time.');

    db.exec('BEGIN IMMEDIATE');
    try {
      const row = interactionById.get(id);
      if (!row) throw new Error('Discord interaction record was not found.');
      if (row.outcome === nextOutcome) {
        db.exec('COMMIT');
        return Object.freeze({ interactionId: id, outcome: row.outcome, completedAt: row.completed_at, reused: true });
      }
      if (!TRANSITIONS[row.outcome]?.has(nextOutcome)) throw new Error('Discord interaction outcome transition is invalid.');
      const changed = updateOutcome.run(nextOutcome, completed, id, row.outcome).changes;
      if (changed !== 1) throw new Error('Discord interaction outcome changed before the update completed.');
      db.exec('COMMIT');
      return Object.freeze({ interactionId: id, outcome: nextOutcome, completedAt: completed, reused: false });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return Object.freeze({ beginInteraction, transitionOutcome });
}
