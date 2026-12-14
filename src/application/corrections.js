import { randomUUID } from 'node:crypto';
import { createWriteQueue } from '../persistence/write-queue.js';
import { FIELD_NAMES } from '../domain/field-candidate-parser.js';
import { validateCorrectionValue } from '../domain/correction-value-contract.js';

const ACTOR_ROLES = new Set(['participant', 'administrator', 'operator']);

function encodeJsonValue(value) {
  const ancestors = new Set();
  function visit(item, depth) {
    if (depth > 32) throw new Error('Correction value must be JSON-compatible and no more than 32 levels deep.');
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object') throw new Error('Correction value must be JSON-compatible.');
    if (ancestors.has(item)) throw new Error('Correction value must be JSON-compatible and cannot contain cycles.');
    const prototype = Object.getPrototypeOf(item);
    if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) {
      throw new Error('Correction value must be a plain JSON-compatible object.');
    }
    ancestors.add(item);
    if (Array.isArray(item)) {
      for (const child of item) visit(child, depth + 1);
    } else {
      for (const [key, child] of Object.entries(item)) {
        if (typeof key !== 'string') throw new Error('Correction value must be JSON-compatible.');
        visit(child, depth + 1);
      }
    }
    ancestors.delete(item);
  }

  visit(value, 0);
  const encoded = JSON.stringify(value);
  if (encoded === undefined || Buffer.byteLength(encoded, 'utf8') > 8192) {
    throw new Error('Correction value must be JSON-compatible and no larger than 8192 bytes.');
  }
  return encoded;
}

function validateActor(actor, localOwnerAuthorized = false) {
  if (!actor || typeof actor !== 'object' || Array.isArray(actor)) throw new Error('A verified correction actor is required.');
  const identity = typeof actor.identity === 'string' ? actor.identity.trim() : '';
  const role = actor.role;
  const participantId = typeof actor.participantId === 'string' ? actor.participantId.trim() : '';
  if (!identity || identity.length > 200 || !ACTOR_ROLES.has(role)) {
    throw new Error('A verified correction actor identity and role are required.');
  }
  if (role !== 'operator' && !(role === 'administrator' && localOwnerAuthorized === true) && !participantId) throw new Error('A linked participant identity is required for this correction role.');
  return { identity, role, participantId };
}

export function createCorrectionService({
  opened,
  reconciliationMethod,
  writeQueue = opened?.writeQueue ?? createWriteQueue(),
  authorizeOperator = () => false,
  authorizeLocalAdministrator = async () => false,
  now = () => new Date().toISOString(),
} = {}) {
  const repository = opened?.repositories?.corrections;
  if (!repository) throw new Error('An open DWBOT persistence context with a correction repository is required.');
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Persistence services must share the database write queue.');
  if (typeof reconciliationMethod !== 'string' || !reconciliationMethod.trim() || reconciliationMethod === 'pending-user-choice') {
    throw new Error('A user-selected reconciliation method must be configured before corrections can be applied.');
  }
  if (typeof authorizeOperator !== 'function' || typeof now !== 'function') {
    throw new Error('Correction authorization and clock functions must be configured.');
  }

  async function applyCorrection({
    recordId, fieldName, correctedValue, reason, actor: actorInput, participantIdempotencyKey = null, participantRequestHash = null,
  } = {}) {
    if (typeof recordId !== 'string' || !recordId.trim()) throw new Error('A reconciled record ID is required.');
    if (!FIELD_NAMES.includes(fieldName)) throw new Error('Correction field is not part of the ten-field DWBOT contract.');
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000) {
      throw new Error('A correction reason between 1 and 1000 characters is required.');
    }
    const localOwnerAuthorized = actorInput?.role === 'administrator' && await authorizeLocalAdministrator(actorInput) === true;
    const actor = validateActor(actorInput, localOwnerAuthorized);
    const validatedValue = validateCorrectionValue(fieldName, correctedValue);
    const correctedValueJson = encodeJsonValue(validatedValue);

    return writeQueue.run(() => {
      const field = repository.findTarget({ actorParticipantId: actor.participantId || null, recordId, fieldName });
      if (!field) throw new Error('A current reconciled field must exist before it can be corrected.');
      if (reconciliationMethod === 'record-specific'
        ? (!field.reconciliationMethod || field.reconciliationMethod === 'pending-user-choice')
        : field.reconciliationMethod !== reconciliationMethod) {
        throw new Error('The record was not created with the currently selected reconciliation method.');
      }
      if (actor.role === 'participant') {
        if (field.ownerParticipantId !== actor.participantId ||
            field.actorDiscordUserId !== actor.identity ||
            !['participant', 'captain'].includes(field.actorEventRole)) {
          throw new Error('A participant may correct only their own submission in an eligible event.');
        }
      } else if (actor.role === 'administrator') {
        if (!localOwnerAuthorized && (field.actorDiscordUserId !== actor.identity || field.actorEventRole !== 'administrator')) {
          throw new Error('A correction requires an administrator role in this event.');
        }
      } else {
        const allowed = authorizeOperator(Object.freeze({ ...actor }), Object.freeze({
          recordId: field.recordId,
          submissionId: field.submissionId,
          eventId: field.eventId,
          ownerParticipantId: field.ownerParticipantId,
        }));
        if (allowed !== true) throw new Error('A correction requires an explicitly authorized operator.');
      }

      const correctionId = randomUUID();
      const correctedAt = now();
      const result = repository.applyCorrection({
        correctionId, recordId, fieldName, priorValueJson: field.selectedValueJson, correctedValueJson,
        actorIdentity: actor.identity, actorRole: actor.role, reason, correctedAt,
        participantIdempotencyKey, participantRequestHash,
      });
      return Object.freeze({
        correctionId: result.correctionId || correctionId, recordId, fieldName,
        priorValue: result.priorValueJson === null ? null : JSON.parse(result.priorValueJson),
        correctedValue: JSON.parse(result.correctedValueJson),
        actorIdentity: actor.identity, actorRole: actor.role, correctedAt: result.correctedAt, reused: result.reused === true,
      });
    });
  }

  async function applyParticipantSubmissionCorrection({
    eventId, participantId, submissionId, fieldName, correctedValue, reason, actor: actorInput,
    idempotencyKey, requestHash,
  } = {}) {
    const actor = validateActor(actorInput);
    if (actor.role !== 'participant' || actor.participantId !== participantId) {
      throw Object.assign(new Error('Participant correction is not authorized.'), { code: 'not_authorized' });
    }
    const target = repository.findParticipantRecordForSubmission({ eventId, participantId, submissionId, participantIdempotencyKey: idempotencyKey });
    if (!target) throw Object.assign(new Error('A completed result for this participant submission is not available.'), { code: 'not_authorized' });
    return applyCorrection({
      recordId: target.recordId, fieldName, correctedValue, reason, actor,
      participantIdempotencyKey: idempotencyKey, participantRequestHash: requestHash,
    });
  }

  return Object.freeze({ applyCorrection, applyParticipantSubmissionCorrection, get pendingWrites() { return writeQueue.pending; } });
}
