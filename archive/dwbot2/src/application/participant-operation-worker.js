import { validateParticipantOperationEnvelope, validateParticipantOperationResult } from '../feed/participant-operation-relay.js';

const ACTION_ID = /^act_[A-Fa-f0-9]{32}$/;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const PARTICIPANT_ID = /^[A-Za-z0-9_-]{1,100}$/;

function validateClaimedOperation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== ['attempt','createdAt','eventCode','expiresAt','idempotencyKey','operationId','participantId','payload','requestId','schemaVersion'].sort().join(',')) {
    throw new Error('Owner relay returned an invalid operation.');
  }
  if (!ACTION_ID.test(value.requestId || '') || !EVENT_CODE.test(value.eventCode || '') || !PARTICIPANT_ID.test(value.participantId || '') ||
      !Number.isSafeInteger(value.createdAt) || !Number.isSafeInteger(value.expiresAt) || !Number.isSafeInteger(value.attempt) || value.attempt < 1) {
    throw new Error('Owner relay returned an invalid operation.');
  }
  const envelope = validateParticipantOperationEnvelope({ operationId: value.operationId, schemaVersion: value.schemaVersion,
    idempotencyKey: value.idempotencyKey, payload: value.payload });
  return Object.freeze({ ...value, ...envelope });
}
export function createParticipantOperationWorker({ client, dispatch } = {}) {
  if (!client || typeof client.claimParticipantOperations !== 'function' || typeof client.completeParticipantOperation !== 'function' || typeof dispatch !== 'function') {
    throw new Error('Owner participant operation worker dependencies are incomplete.');
  }
  let pumping = false;
  async function pumpOnce({ limit = 10 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) throw new Error('Participant operation poll limit must be between 1 and 10.');
    if (pumping) return Object.freeze({ claimed: 0, completed: 0, deferred: 0 });
    pumping = true;
    try {
      const claim = await client.claimParticipantOperations({ limit });
      if (!claim || !Array.isArray(claim.operations) || claim.operations.length > limit) throw new Error('Owner relay returned an invalid claim.');
      let completed = 0; let deferred = 0;
      for (const raw of claim.operations) {
        try {
          const operation = validateClaimedOperation(raw);
          const dispatched = await dispatch(operation);
          if (!dispatched || typeof dispatched !== 'object' || Array.isArray(dispatched) || Object.keys(dispatched).sort().join(',') !== 'result,status') {
            throw new Error('Participant action handler returned an invalid result.');
          }
          const result = Object.freeze({ status: dispatched.status, result: validateParticipantOperationResult(operation.operationId, dispatched.status, dispatched.result) });
          await client.completeParticipantOperation({ requestId: operation.requestId, ...result });
          completed += 1;
        } catch { deferred += 1; }
      }
      return Object.freeze({ claimed: claim.operations.length, completed, deferred });
    } finally { pumping = false; }
  }
  return Object.freeze({ pumpOnce, get isPumping() { return pumping; } });
}
