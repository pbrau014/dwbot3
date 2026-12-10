import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantOperationWorker } from '../src/application/participant-operation-worker.js';
import { FIELD_NAMES } from '../src/domain/field-candidate-parser.js';

const operation = Object.freeze({ requestId: 'act_0123456789abcdef0123456789abcdef', eventCode: 'CHAT_1', participantId: 'participant_1',
  operationId: 'send-tournament-chat', schemaVersion: 1, idempotencyKey: 'participant-chat-request-0001',
  payload: { message: 'Synthetic message' }, createdAt: 1000, expiresAt: 121000, attempt: 1 });

test('owner worker dispatches a claimed action and returns only its typed result to the relay', async () => {
  const completed = [];
  const worker = createParticipantOperationWorker({
    client: { async claimParticipantOperations() { return { operations: [operation] }; }, async completeParticipantOperation(value) { completed.push(value); } },
    async dispatch(value) { assert.deepEqual(value, operation); return { status: 'completed', result: { messageId: '22345678901234567' } }; },
  });
  const outcome = await worker.pumpOnce();
  assert.deepEqual(outcome, { claimed: 1, completed: 1, deferred: 0 });
  assert.deepEqual(completed, [{ requestId: operation.requestId, status: 'completed', result: { messageId: '22345678901234567' } }]);
});

test('owner worker leaves transient failures leased for retry instead of reporting false completion', async () => {
  const completed = [];
  const worker = createParticipantOperationWorker({
    client: { async claimParticipantOperations() { return { operations: [operation] }; }, async completeParticipantOperation(value) { completed.push(value); } },
    async dispatch() { throw new Error('temporary Discord outage'); },
  });
  const outcome = await worker.pumpOnce();
  assert.deepEqual(outcome, { claimed: 1, completed: 0, deferred: 1 });
  assert.deepEqual(completed, []);
});

test('owner worker forwards only the allowlisted private submission status projection', async () => {
  const statusOperation = Object.freeze({ ...operation, operationId: 'get-my-submission-status', payload: { submissionId: 'submission_1' } });
  const completed = [];
  const safe = { submissionStatus: 'completed', receivedAt: '2026-11-09T16:30:00.000Z', resultStatus: 'not_ready', fields: [], requiredManualMetrics: [], allowedManualMetrics: ['credits','freeXp','base_xp'],
    score: { status: 'not_calculated', totalMicrounits: null, calculatedAt: null } };
  const worker = createParticipantOperationWorker({
    client: { async claimParticipantOperations() { return { operations: [statusOperation] }; }, async completeParticipantOperation(value) { completed.push(value); } },
    async dispatch() { return { status: 'completed', result: safe }; },
  });
  assert.deepEqual(await worker.pumpOnce(), { claimed: 1, completed: 1, deferred: 0 });
  assert.deepEqual(completed, [{ requestId: statusOperation.requestId, status: 'completed', result: safe }]);

  const unsafeWorker = createParticipantOperationWorker({
    client: { async claimParticipantOperations() { return { operations: [statusOperation] }; }, async completeParticipantOperation() {} },
    async dispatch() { return { status: 'completed', result: { ...safe, rawText: 'must never cross the relay' } }; },
  });
  assert.deepEqual(await unsafeWorker.pumpOnce(), { claimed: 1, completed: 0, deferred: 1 });
  assert.equal(FIELD_NAMES.length, 10);
});
