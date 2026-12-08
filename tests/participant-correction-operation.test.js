import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { validateParticipantOperationEnvelope } from '../src/feed/participant-operation-relay.js';

test('participant correction operation is accepted only with a typed field payload', () => {
  const envelope = { operationId: 'correct-own-submission-field', schemaVersion: 1, idempotencyKey: 'participant-correction-request-0001', payload: { submissionId: 'submission_1', fieldName: 'damage', correctedValue: 15000, reason: 'Verified against my scoreboard.' } };
  assert.deepEqual(validateParticipantOperationEnvelope(envelope), envelope);
  assert.throws(() => validateParticipantOperationEnvelope({ ...envelope, payload: { ...envelope.payload, fieldName: 'private' } }), /invalid_participant_operation/);
});

test('participant correction treats the tenth result field kills as a non-negative integer', () => {
  const envelope = { operationId: 'correct-own-submission-field', schemaVersion: 1, idempotencyKey: 'participant-correction-kills-0001',
    payload: { submissionId: 'submission_1', fieldName: 'kills', correctedValue: 2, reason: 'Verified against the Personal Score screen.' } };
  assert.deepEqual(validateParticipantOperationEnvelope(envelope), envelope);
  assert.throws(() => validateParticipantOperationEnvelope({ ...envelope, payload: { ...envelope.payload, correctedValue: '2' } }), /invalid_participant_operation/);
});

test('participant viewer includes the own-result correction control and typed relay action', async () => {
  const html = await fs.readFile(new URL('../src/participant-viewer/viewer.html', import.meta.url), 'utf8');
  const script = await fs.readFile(new URL('../src/participant-viewer/viewer.js', import.meta.url), 'utf8');
  assert.match(html, /participant-correction-form/);
  assert.match(html, /participant-correction-submission/);
  assert.match(html, /participant-correction-field/);
  assert.match(html, /participant-correction-value/);
  assert.match(html, /participant-correction-reason/);
  assert.match(script, /correct-own-submission-field/);
});
